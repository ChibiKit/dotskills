//! 훅의 상태: 막은 기록의 영수증, 세션에 이미 넣은 기록, 아직 전하지 못한 글.
//!
//! `<DOTSKILLS_HOME>/state/runtime.db` 에 적고, JS 훅이 읽는 옛 파일도 함께 맞춘다. 그래서 언제 JS 로 되돌려도 같은 기록으로 다시 막지 않고 글도 잃지 않는다.
//! 압축·프롬프트·종료 훅은 JS 가 맡아 세션 파일을 고치므로, 파일이 있으면 파일이 이긴다. 파일이 없을 때 DB 를 읽는다.
use super::normalize::NormalizedHookEvent;
use super::text::hash;
use super::{Commit, Failure};
use crate::runtime_db::{RuntimeDb, UnixSeconds};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

const TTL: i64 = 7 * 24 * 60 * 60;
const KEEP_SEEN: usize = 500;
const DENIED: &str = "decision-deny";
const SESSIONS: &str = "hook-session";
const PENDING: &str = "hook-pending";

fn expiry() -> Option<UnixSeconds> {
    Some(UnixSeconds(chrono::Utc::now().timestamp() + TTL))
}

fn open_db(state: &Path) -> Result<RuntimeDb, Failure> {
    fs::create_dir_all(state)?;
    Ok(RuntimeDb::open(state)?.keep_wal()?)
}

/// 있을 때만 연다. 읽으려고 DB 를 만들지 않는다.
fn existing_db(state: &Path) -> Result<Option<RuntimeDb>, Failure> {
    Ok(if state.join("runtime.db").exists() { Some(RuntimeDb::open(state)?.keep_wal()?) } else { None })
}

fn write_atomic(file: &Path, text: &str) -> Result<(), Failure> {
    let temp = PathBuf::from(format!("{}.{}.tmp", file.display(), std::process::id()));
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let done = fs::write(&temp, text).and_then(|()| fs::rename(&temp, file));
    if done.is_err() {
        let _ = fs::remove_file(&temp);
    }
    Ok(done?)
}

/// 없거나 깨졌으면 `None`.
fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

fn strings(value: Option<&Value>) -> Vec<String> {
    let items = value.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    items.iter().filter_map(Value::as_str).map(str::to_owned).collect()
}

/// 세션의 문맥에 이미 넣은 기록과, JS 프롬프트·종료 훅이 쓰는 `turn`.
#[derive(Debug)]
pub struct Seen {
    keys: Vec<String>,
    turn: Value,
}

impl Seen {
    fn read(state: &Path, session: &str, db: Option<&RuntimeDb>) -> Result<Self, Failure> {
        let key = hash(session, 16);
        let saved = match (read_json(&seen_file(state, session)), db) {
            (Some(saved), _) => Some(saved),
            (None, Some(db)) => db.get(SESSIONS, &key)?.and_then(|text| serde_json::from_str(&text).ok()),
            (None, None) => None,
        };
        Ok(Self {
            keys: strings(saved.as_ref().and_then(|s| s.get("seen"))),
            turn: saved.as_ref().and_then(|s| s.get("turn")).cloned().unwrap_or(Value::Null),
        })
    }

    pub fn keys(&self) -> HashSet<String> {
        self.keys.iter().cloned().collect()
    }

    pub fn extend(mut self, shown: Vec<String>) -> Self {
        self.keys.extend(shown);
        let extra = self.keys.len().saturating_sub(KEEP_SEEN);
        self.keys.drain(..extra);
        self
    }

    fn write(&self, state: &Path, session: &str, db: &mut RuntimeDb) -> Result<(), Failure> {
        let text = json!({"seen": self.keys, "turn": self.turn}).to_string();
        db.set(SESSIONS, &hash(session, 16), &text, expiry())?;
        write_atomic(&seen_file(state, session), &text)
    }
}

fn seen_file(state: &Path, session: &str) -> PathBuf {
    state.join("decision-memory").join("sessions").join(format!("{}.json", hash(session, 16)))
}

/// 세션을 새로 시작하거나 압축하면 이미 넣은 기록을 `keys` 로 바꾼다. 만료된 상태도 함께 치운다.
pub fn reset_seen(state: &Path, session: &str, keys: Vec<String>, commit: &Commit) -> Result<(), Failure> {
    let mut db = open_db(state)?;
    let seen = Seen { keys, ..Seen::read(state, session, Some(&db))? };
    commit.begin()?;
    seen.write(state, session, &mut db)?;
    db.prune_expired()?;
    Ok(())
}

fn receipt_file(state: &Path, project: &str, session: &str) -> PathBuf {
    state.join("decision-read").join(project).join(format!("{}.json", hash(session, 64)))
}

/// 엔진은 오래 쓰지 않은 세션 파일을 지운다. 다시 쓸 일이 없는 영수증도 하루에 한 번 시각만 새로 적는다.
fn keep_fresh(file: &Path) {
    let now = SystemTime::now();
    let old = fs::metadata(file).and_then(|m| m.modified()).is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age.as_secs() > 86_400));
    if old {
        let _ = OpenOptions::new().write(true).open(file).and_then(|f| f.set_modified(now));
    }
}

/// 한 세션의 영수증과 넣은 기록. 살아 있는 동안 잠겨 있다.
#[must_use]
pub struct SessionState<'a> {
    root: &'a Path,
    session: &'a str,
    db: RuntimeDb,
    receipts: PathBuf,
    /// 이 세션과 부모들의 영수증 파일.
    files: Vec<PathBuf>,
    /// DB 에서 읽을 세션들.
    sessions: Vec<String>,
    project: &'a str,
    lock: PathBuf,
    held: Option<File>,
}

impl<'a> SessionState<'a> {
    pub fn lock(root: &'a Path, project: &'a str, session: &'a str, parents: &[&str]) -> Result<Self, Failure> {
        let receipts = receipt_file(root, project, session);
        if let Some(dir) = receipts.parent() {
            fs::create_dir_all(dir)?;
        }
        let db = open_db(root)?;
        let lock = PathBuf::from(format!("{}.lock", receipts.display()));
        let held = acquire(&lock)?;
        let all: Vec<&str> = std::iter::once(session).chain(parents.iter().copied()).collect();
        Ok(Self {
            root,
            session,
            db,
            files: all.iter().map(|id| receipt_file(root, project, id)).collect(),
            sessions: all.iter().map(|id| hash(id, 64)).collect(),
            receipts,
            project,
            lock,
            held: Some(held),
        })
    }

    pub fn seen(&self) -> Result<Seen, Failure> {
        Seen::read(self.root, self.session, Some(&self.db))
    }

    /// 이미 한 번 막은 기록. 옛 파일에 적힌 것도 센다.
    pub fn denied(&self) -> Result<HashSet<String>, Failure> {
        let mut keys = HashSet::new();
        for file in &self.files {
            keep_fresh(file);
            keys.extend(strings(read_json(file).as_ref()));
        }
        let prefix = format!("{}:", self.project);
        for session in &self.sessions {
            let receipts = self.db.list_receipts(session)?;
            keys.extend(receipts.iter().filter(|r| r.kind == DENIED).filter_map(|r| r.key.strip_prefix(&prefix)).map(str::to_owned));
        }
        Ok(keys)
    }

    pub fn record(&mut self, project: &str, seen: Seen, denied: &[String]) -> Result<(), Failure> {
        for key in denied {
            self.db.receipt(&self.sessions[0], DENIED, &format!("{project}:{key}"), "", expiry())?;
        }
        seen.write(self.root, self.session, &mut self.db)?;
        if !denied.is_empty() {
            let mut keys = strings(read_json(&self.receipts).as_ref());
            keys.extend(denied.iter().filter(|key| !keys.contains(key)).cloned().collect::<Vec<_>>());
            write_atomic(&self.receipts, &json!(keys).to_string())?;
        }
        Ok(())
    }
}

impl Drop for SessionState<'_> {
    fn drop(&mut self) {
        // Windows 는 열린 파일을 지우지 못하므로 먼저 닫는다.
        self.held.take();
        let _ = fs::remove_file(&self.lock);
    }
}

/// `plugins/decision-memory/lib/receipts.mjs` 와 같은 잠금 파일. 두 엔진이 섞여 돌아도 한 번만 막는다.
fn acquire(lock: &Path) -> Result<File, Failure> {
    let until = Instant::now() + Duration::from_secs(1);
    loop {
        match OpenOptions::new().write(true).create_new(true).open(lock) {
            Ok(file) => return Ok(file),
            // Windows 는 다른 프로세스가 지우는 중인 파일에 PermissionDenied 를 낸다.
            Err(error) if matches!(error.kind(), ErrorKind::AlreadyExists | ErrorKind::PermissionDenied) && Instant::now() < until => {
                let stale = fs::metadata(lock)
                    .and_then(|m| m.modified())
                    .is_ok_and(|at| SystemTime::now().duration_since(at).is_ok_and(|age| age.as_secs() > 30));
                if stale {
                    let _ = fs::remove_file(lock);
                } else {
                    std::thread::sleep(Duration::from_millis(3));
                }
            }
            Err(error) => return Err(error.into()),
        }
    }
}

/// 아직 모델에게 전하지 못한 글. 세션·하위 에이전트·플러그인마다 한 줄이고, 이름은 JS 다리의 `state/grok-context/<이름>.json` 과 같다.
pub struct PendingQueue<'a> {
    state: &'a Path,
    /// 세션을 모르면 `None`. 적지도 꺼내지도 않는다.
    name: Option<String>,
}

impl<'a> PendingQueue<'a> {
    /// `target` 은 등록된 명령에 적힌 글자 그대로여야 JS 다리와 이름이 같다.
    pub fn new(state: &'a Path, call: &NormalizedHookEvent, target: &str) -> Self {
        let name = call.session.as_ref().map(|session| {
            let agent = call.agent.as_ref().map_or("", |a| a.as_str());
            format!("{}.{}", hash(session.as_str(), 16), hash(&json!([session.as_str(), agent, target]).to_string(), 24))
        });
        Self { state, name }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.state.join("grok-context").join(format!("{name}.json"))
    }

    pub fn add(&self, blocks: &[&str], commit: &Commit) -> Result<(), Failure> {
        let blocks: Vec<_> = blocks.iter().filter(|b| !b.is_empty()).collect();
        let Some(name) = self.name.as_ref().filter(|_| !blocks.is_empty()) else {
            return Ok(());
        };
        let mut db = open_db(self.state)?;
        commit.begin()?;
        db.update(PENDING, name, expiry(), |old| {
            let mut all = strings(old.and_then(|text| serde_json::from_str(text).ok()).as_ref());
            for block in &blocks {
                if !all.iter().any(|b| b == **block) {
                    all.push((**block).to_owned());
                }
            }
            Some(json!(all).to_string())
        })?;
        Ok(())
    }

    /// 꺼내면서 지운다. 함께 끝난 도구 가운데 하나만 가져간다. 전할 것이 없으면 아무것도 쓰지 않는다.
    pub fn take(&self, commit: &Commit) -> Result<Vec<String>, Failure> {
        let Some(name) = &self.name else {
            return Ok(Vec::new());
        };
        let file = self.file(name);
        let mut db = existing_db(self.state)?;
        let waiting = match &db {
            Some(db) => db.get(PENDING, name)?.is_some(),
            None => false,
        };
        let legacy = file.exists();
        if !waiting && !legacy {
            return Ok(Vec::new());
        }
        commit.begin()?;
        let mut all = Vec::new();
        if legacy {
            let taken = PathBuf::from(format!("{}.{}.taken", file.display(), std::process::id()));
            if fs::rename(&file, &taken).is_ok() {
                all = strings(read_json(&taken).as_ref());
                let _ = fs::remove_file(&taken);
            }
        }
        if let (true, Some(db)) = (waiting, &mut db) {
            let saved = db.update(PENDING, name, None, |_| None)?;
            for block in strings(saved.and_then(|text| serde_json::from_str(&text).ok()).as_ref()) {
                if !all.contains(&block) {
                    all.push(block);
                }
            }
        }
        Ok(all)
    }
}
