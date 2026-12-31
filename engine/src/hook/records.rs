//! 결정 DB 를 읽기 전용으로 열어 활성 결정·정정과 등급을 낸다. `plugins/decision-memory/lib/{store,grade}.mjs` 와 같은 규칙이다.
use super::text::{hash, SPACE};
use chrono::{Duration, Utc};
use regex::Regex;
use rusqlite::{Connection, OpenFlags, OptionalExtension, Result, Row};
use std::cell::{LazyCell, OnceCell};
use std::collections::{HashMap, HashSet};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Decision,
    Correction,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Decision => "decision",
            Self::Correction => "correction",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Decision => "결정",
            Self::Correction => "정정",
        }
    }

    fn table(self) -> &'static str {
        match self {
            Self::Decision => "decisions",
            Self::Correction => "corrections",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tier {
    /// 스코프에 걸리면 세션에 한 번 막는다. 값은 까닭이다.
    Block(&'static str),
    Advise,
}

impl Tier {
    pub fn blocks(self) -> bool {
        match self {
            Self::Block(_) => true,
            Self::Advise => false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Record {
    pub kind: Kind,
    pub id: i64,
    pub ts: String,
    pub text: String,
    pub quote: Option<String>,
    pub scope: Option<String>,
    pub grade: Option<String>,
}

impl Record {
    /// 막은 기록과 이미 넣은 기록을 견주는 값.
    pub fn key(&self) -> String {
        hash(&format!("{}:{}:{}", self.kind.name(), self.id, self.text), 16)
    }
}

/// 끝나지 않은 대기 작업.
pub struct Pending {
    pub id: i64,
    pub command: String,
    pub pid: Option<i64>,
    pub notify: Option<String>,
    pub opened_at: String,
}

pub struct Store {
    db: Connection,
    decision_columns: HashSet<String>,
    correction_columns: HashSet<String>,
}

impl Store {
    /// 기록이 아직 없으면 `None`.
    pub fn open(file: &Path) -> Result<Option<Self>> {
        if !file.exists() {
            return Ok(None);
        }
        let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(std::time::Duration::from_secs(3))?;
        let columns = |kind: Kind| -> Result<HashSet<String>> {
            db.prepare("SELECT name FROM pragma_table_info(?)")?.query_map([kind.table()], |r| r.get(0))?.collect()
        };
        let (decision_columns, correction_columns) = (columns(Kind::Decision)?, columns(Kind::Correction)?);
        Ok(Some(Self { db, decision_columns, correction_columns }))
    }

    /// 옛 DB 에 없는 열은 NULL 로 읽는다.
    fn column(&self, kind: Kind, name: &'static str) -> &'static str {
        let have = match kind {
            Kind::Decision => &self.decision_columns,
            Kind::Correction => &self.correction_columns,
        };
        if have.contains(name) { name } else { "NULL" }
    }

    /// 활성 정정을 최신순으로, 이어서 활성 결정을 최신순으로.
    pub fn active(&self) -> Result<Vec<Record>> {
        let mut all = Vec::new();
        for kind in [Kind::Correction, Kind::Decision] {
            let active = if self.column(kind, "status") == "status" { "WHERE status='active'" } else { "" };
            let sql = format!(
                "SELECT id, ts, text, quote, {}, {} FROM {} {active} ORDER BY ts DESC, id DESC",
                self.column(kind, "scope"),
                self.column(kind, "grade"),
                kind.table(),
            );
            let read = |r: &Row| {
                Ok(Record { kind, id: r.get(0)?, ts: r.get(1)?, text: r.get(2)?, quote: r.get(3)?, scope: r.get(4)?, grade: r.get(5)? })
            };
            for record in self.db.prepare(&sql)?.query_map([], read)? {
                all.push(record?);
            }
        }
        Ok(all)
    }

    pub fn open_pending(&self) -> Result<Vec<Pending>> {
        self.db
            .prepare("SELECT id, command, pid, notify, coalesce(opened_at, ts, '') FROM pending WHERE status='open' ORDER BY id")?
            .query_map([], |r| {
                Ok(Pending { id: r.get(0)?, command: r.get(1)?, pid: r.get(2)?, notify: r.get(3)?, opened_at: r.get(4)? })
            })?
            .collect()
    }

    /// 대체 사슬의 끝. 없는 번호면 `None`.
    pub fn latest(&self, kind: Kind, id: i64) -> Result<Option<(Kind, i64)>> {
        let (mut at, mut seen) = ((kind, id), HashSet::new());
        loop {
            let sql = format!(
                "SELECT {}, {}, {} FROM {} WHERE id=?",
                self.column(at.0, "status"),
                self.column(at.0, "superseded_by"),
                self.column(at.0, "superseded_by_kind"),
                at.0.table(),
            );
            type Link = (Option<String>, Option<i64>, Option<String>);
            let row: Option<Link> = self.db.query_row(&sql, [at.1], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
            let Some((status, by, by_kind)) = row else {
                return Ok(None);
            };
            let next = by.filter(|&id| id != 0 && status.as_deref() == Some("superseded"));
            match next {
                Some(id) if seen.insert(at) => {
                    at = (if by_kind.as_deref() == Some("correction") { Kind::Correction } else { Kind::Decision }, id);
                }
                _ => return Ok(Some(at)),
            }
        }
    }

    /// 최근 30일의 정정. 같은 일을 또 고쳤는지 보려고 대체된 것도 넣는다.
    fn recent_corrections(&self) -> Result<Vec<(i64, String)>> {
        let since = (Utc::now() - Duration::days(30)).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
        self.db
            .prepare("SELECT id, text FROM corrections WHERE ts >= ? ORDER BY ts DESC, id DESC")?
            .query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect()
    }
}

/// 최근 정정의 번호 → 낱말, 낱말 → 그 낱말을 쓴 번호들.
struct RepeatIndex {
    stems: HashMap<i64, HashSet<String>>,
    users: HashMap<String, Vec<i64>>,
}

pub struct Grader<'a> {
    store: &'a Store,
    security: LazyCell<Regex>,
    destructive: LazyCell<Regex>,
    says_repeat: LazyCell<Regex>,
    words: LazyCell<Regex>,
    recent: OnceCell<RepeatIndex>,
}

/// JS 정규식의 `\s`·`\S`·`\b` 를 같은 뜻으로 옮긴다.
fn regex(pattern: &str) -> Regex {
    Regex::new(&pattern.replace(r"\s", SPACE).replace(r"\b", r"(?-u:\b)").replace(r"\S", &SPACE.replacen('[', "[^", 1)))
        .expect("built-in pattern")
}

impl<'a> Grader<'a> {
    pub fn new(store: &'a Store) -> Self {
        Self {
            store,
            security: LazyCell::new(|| regex(
                r"(?i)비밀\s*(?:키|값|번호|정보)|시크릿|(?:API|개인|비공개)\s*키|자격\s*증명|크리덴셜|취약점|유출|보안|\b(?:secrets?|credentials?|passwords?|private keys?|api keys?|vulnerabilit(?:y|ies)|security)\b",
            )),
            destructive: LazyCell::new(|| regex(
                r"(?i)\brm\s+-[A-Za-z0-9_]*[rf]|--force\b|\bforce[- ]push|강제\s*푸시|reset\s+--hard|\bdrop\s+(?:table|database)|\btruncate\b|(?:데이터|기록|DB|파일|폴더|백업)\S*\s*(?:삭제|손실|지우|초기화)|영구\s*삭제|파괴|\b(?:destructive|irreversible|data loss)\b",
            )),
            says_repeat: LazyCell::new(|| regex(r"(?i)반복\s*위반|재차\s*위반|\brepeat(?:ed)? violation")),
            words: LazyCell::new(|| regex(r"[\p{L}\p{N}_]{2,}")),
            recent: OnceCell::new(),
        }
    }

    /// 견줄 낱말. 한글은 조사와 어미가 붙으므로 앞 두 글자만 본다.
    fn stems(&self, text: &str) -> HashSet<String> {
        let lower = text.to_lowercase();
        let words = self.words.find_iter(&lower).map(|w| w.as_str()).filter(|w| !w.bytes().all(|b| b.is_ascii_digit()));
        words
            .map(|word| if word.starts_with(|c| ('가'..='힣').contains(&c)) { word.chars().take(2).collect() } else { word.to_owned() })
            .collect()
    }

    fn recent(&self) -> Result<&RepeatIndex> {
        if let Some(index) = self.recent.get() {
            return Ok(index);
        }
        let stems: HashMap<_, _> = self.store.recent_corrections()?.into_iter().map(|(id, text)| (id, self.stems(&text))).collect();
        let mut users: HashMap<String, Vec<i64>> = HashMap::new();
        for (id, own) in &stems {
            for stem in own {
                users.entry(stem.clone()).or_default().push(*id);
            }
        }
        Ok(self.recent.get_or_init(|| RepeatIndex { stems, users }))
    }

    /// 낱말이 셋 이상, 짧은 쪽의 60% 이상 겹치는 정정이 최근에 또 있으면 반복 위반이다.
    fn is_repeat(&self, record: &Record) -> Result<bool> {
        let RepeatIndex { stems, users } = self.recent()?;
        let Some(own) = stems.get(&record.id) else {
            return Ok(false);
        };
        if self.says_repeat.is_match(&record.text) {
            return Ok(true);
        }
        let mut shared: HashMap<i64, usize> = HashMap::new();
        for other in own.iter().flat_map(|stem| &users[stem]).filter(|&&other| other != record.id) {
            *shared.entry(*other).or_default() += 1;
        }
        Ok(shared.iter().any(|(other, &count)| count >= 3 && count * 10 >= own.len().min(stems[other].len()) * 6))
    }

    /// 사람이 적은 등급이 언제나 이긴다. normal 이라고 적은 것은 추정으로도 반복으로도 올리지 않는다.
    pub fn tier(&self, record: &Record) -> Result<Tier> {
        Ok(match record.grade.as_deref() {
            Some("normal") => Tier::Advise,
            Some("security") => Tier::Block("보안"),
            Some("destructive") => Tier::Block("파괴"),
            Some(_) => Tier::Block("치명"),
            None if self.security.is_match(&record.text) => Tier::Block("보안"),
            None if self.destructive.is_match(&record.text) => Tier::Block("파괴"),
            None if record.kind == Kind::Correction && self.is_repeat(record)? => Tier::Block("반복 위반"),
            None => Tier::Advise,
        })
    }
}
