//! `<DOTSKILLS_HOME>/state` 에서 끝난 세션의 파일을 지운다. 세션 파일로 알아본 것만 지우고 나머지는 모두 남긴다.
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, DirEntry};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const TTL_DAYS: (&str, u64) = ("DOTSKILLS_STATE_TTL_DAYS", 7);
/// 이름이 해시라 세션 파일인지 알 수 없는 폴더 가운데, 지워도 다음 세션이 다시 만드는 곳.
const SESSION_DIRS: [&str; 4] = [
    "decision-memory/sessions",
    "decision-memory/checks",
    "grok-context",
    "review-tier-cache",
];
/// 프로젝트마다 하위 폴더를 두는 세션 폴더.
const PROJECT_SESSION_DIRS: [&str; 1] = ["decision-read"];

/// 값이 없거나 1 이상의 정수가 아니면 기본값을 쓴다.
pub(super) fn ttl(env: impl Fn(&str) -> Option<String>) -> Duration {
    let days = env(TTL_DAYS.0)
        .and_then(|value| value.trim().parse().ok())
        .filter(|days| (1..=36_500).contains(days))
        .unwrap_or(TTL_DAYS.1);
    Duration::from_secs(days * 86_400)
}

/// 마지막으로 쓴 지 `ttl` 이 지난 세션 파일을 지운다. 아직 쓰는 세션의 파일은 오래됐어도 남긴다.
/// 지우지 못한 파일은 다음 실행이 다시 본다.
pub(super) fn clean(state: &Path, now: SystemTime, ttl: Duration) {
    let Some(cutoff) = now.checked_sub(ttl) else {
        return;
    };
    if !is_real_dir(state) {
        return;
    }
    let active = active_sessions(state, cutoff);
    for dir in folders(state) {
        remove_expired(&dir.path(), cutoff, &active, is_session_id);
    }
    for dir in SESSION_DIRS.iter().filter_map(|dir| real_subdir(state, dir)) {
        remove_expired(&dir, cutoff, &active, |_| true);
    }
    for dir in PROJECT_SESSION_DIRS.iter().filter_map(|dir| real_subdir(state, dir)) {
        for project in folders(&dir) {
            remove_expired(&project.path(), cutoff, &active, |_| true);
        }
    }
}

/// 링크와 정션이 아닌 폴더. 링크는 `state` 밖을 가리킬 수 있다.
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// `state` 아래의 정해진 폴더. 거기까지 가는 길에 링크가 하나라도 있으면 없는 것으로 본다.
fn real_subdir(state: &Path, relative: &str) -> Option<PathBuf> {
    relative.split('/').try_fold(state.to_path_buf(), |parent, name| {
        let dir = parent.join(name);
        is_real_dir(&dir).then_some(dir)
    })
}

/// 진짜 하위 폴더만.
fn folders(dir: &Path) -> impl Iterator<Item = DirEntry> {
    entries(dir).filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
}

fn entries(dir: &Path) -> impl Iterator<Item = DirEntry> {
    fs::read_dir(dir).into_iter().flatten().flatten()
}

/// 아직 쓰는 세션들의 [`session_key`]. 어느 플러그인에든 최근에 쓴 파일이나 잠금(`*.lock`), `active/` 표시가 있으면 쓰는 세션이다.
/// shortcut: 잠금과 `active/` 표시는 나이를 보지 않으므로 죽은 세션이 남긴 것도 보호한다. 그런 파일이 쌓이면 소유 프로세스를 확인한다.
fn active_sessions(state: &Path, cutoff: SystemTime) -> HashSet<String> {
    let mut active = HashSet::new();
    let mut scan = |dir: &DirEntry| {
        let marks = dir.file_name() == "active";
        for entry in entries(&dir.path()) {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let recent = || {
                entry
                    .metadata()
                    .is_ok_and(|meta| meta.modified().is_ok_and(|time| time >= cutoff))
            };
            if marks || name.ends_with(".lock") || recent() {
                active.insert(session_key(id_of(name)));
                // UUID 가 아닌 세션 ID 는 점을 담을 수 있고, 해시로 적은 파일의 이름만으로는 알아볼 수 없다.
                let name = name.strip_suffix(".lock").unwrap_or(name);
                let name = name.strip_suffix(".json").unwrap_or(name);
                active.extend([id_of(name), name].map(hashed_key));
            }
        }
    };
    for dir in folders(state) {
        scan(&dir);
        folders(&dir.path()).for_each(|inner| scan(&inner));
    }
    active
}

fn remove_expired(dir: &Path, cutoff: SystemTime, active: &HashSet<String>, matches: impl Fn(&str) -> bool) {
    for entry in entries(dir) {
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| name.ends_with(".json") || name.ends_with(".tmp")) else {
            continue;
        };
        let id = id_of(name);
        if !matches(id) || active.contains(&session_key(id)) {
            continue;
        }
        // 폴더 목록의 시각은 열려 있는 파일에서 낡을 수 있으므로 지우기 직전에 파일을 본다. 링크는 따라가지 않는다.
        let path = entry.path();
        let expired = fs::symlink_metadata(&path)
            .is_ok_and(|meta| meta.is_file() && meta.modified().is_ok_and(|time| time < cutoff));
        if expired {
            let _ = fs::remove_file(path);
        }
    }
}

/// 파일 이름에서 세션을 가리키는 앞부분.
fn id_of(name: &str) -> &str {
    name.split('.').next().unwrap_or_default()
}

fn hashed_key(id: &str) -> String {
    Sha256::digest(id).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// 같은 세션이면 같은 값. 결정 기억과 Grok 다리는 세션 ID 의 SHA-256 을 앞 16자나 전체로 적으므로 앞 16자로 맞춘다.
fn session_key(id: &str) -> String {
    if is_session_id(id) {
        return hashed_key(id);
    }
    let hashed = id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit());
    if hashed { &id[..16] } else { id }.to_owned()
}

/// 호스트의 세션 ID: Claude·Codex 의 UUID, OpenCode 의 `ses_…`.
fn is_session_id(id: &str) -> bool {
    if let Some(rest) = id.strip_prefix("ses_") {
        return rest.len() >= 16 && rest.bytes().all(|b| b.is_ascii_alphanumeric());
    }
    id.len() == 36
        && id.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}
