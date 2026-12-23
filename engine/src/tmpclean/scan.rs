use super::config::{self, Root, PROTECTED_EVIDENCE, STAGED_PREFIX};
use super::marker;
use super::remove::{self, Outcome};
use super::settings::Signatures;
use chrono::{DateTime, TimeDelta, Utc};
use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{self, Path, PathBuf};
use std::process::{Command, Stdio};

pub(super) enum Event {
    Removed,
    WouldRemove,
    Skip(&'static str),
    Error(io::Error),
}

pub(super) struct ScanRoot {
    pub(super) options: Root,
    resolved: io::Result<PathBuf>,
}

impl ScanRoot {
    /// 실제로 있는 루트의 정규 경로.
    pub(super) fn path(&self) -> Option<&Path> {
        self.resolved.as_deref().ok()
    }
}

// Comparison keys are independent of Windows verbatim and separator spelling.
fn path_key(path: &Path) -> Vec<String> {
    let path = path.to_string_lossy().replace('\\', "/").to_lowercase();
    let path = match path.strip_prefix("//?/") {
        Some(path) if path.starts_with("unc/") => format!("//{}", &path[4..]),
        Some(path) => path.to_owned(),
        None => path,
    };
    let mut parts = vec![path[..path.bytes().take_while(|&b| b == b'/').count()].to_owned()];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.len() > 1 => {
                parts.pop();
            }
            _ => parts.push(part.to_owned()),
        }
    }
    parts
}

fn native_path(path: &str) -> PathBuf {
    PathBuf::from(path.replace(['\\', '/'], path::MAIN_SEPARATOR_STR))
}

fn comparison_keys(path: &Path) -> impl Iterator<Item = Vec<String>> {
    let absolute = path::absolute(path).unwrap_or_else(|_| path.to_owned());
    // Preserve the written spelling as well as any existing filesystem alias.
    let resolved = absolute.ancestors().find_map(|ancestor| {
        let resolved = fs::canonicalize(ancestor).ok()?;
        let tail = absolute.strip_prefix(ancestor).ok()?;
        Some(if tail.as_os_str().is_empty() {
            resolved
        } else {
            resolved.join(tail)
        })
    });
    [Some(absolute), resolved]
        .into_iter()
        .flatten()
        .map(|p| path_key(&p))
}

pub(super) struct Protection {
    paths: Vec<Vec<String>>,
    /// 지우지 않는 폴더 이름 패턴(소문자).
    names: Vec<String>,
    signatures: Signatures,
    /// 영구 제외 이름 패턴(소문자, `/` 구분).
    excludes: Vec<String>,
    /// 이 폴더를 품은 후보는 지우지 않는다.
    current_dir: Vec<Vec<String>>,
}

impl Protection {
    pub(super) fn new(paths: impl IntoIterator<Item = String>) -> Self {
        let keys: Vec<_> = paths
            .into_iter()
            .flat_map(|path| comparison_keys(&native_path(&path)))
            .collect();
        Self {
            paths: keys,
            names: Vec::new(),
            signatures: Signatures::default(),
            excludes: Vec::new(),
            current_dir: Vec::new(),
        }
    }

    pub(super) fn matching(mut self, names: Vec<String>, signatures: Signatures) -> Self {
        self.names = names.iter().map(|name| name.to_lowercase()).collect();
        self.signatures = signatures;
        self
    }

    /// 보조 워크트리 정리와 같은 제외 규칙(이름 패턴·현재 폴더)을 더한다.
    pub(super) fn excluding(mut self, patterns: Vec<String>, current_dir: Option<PathBuf>) -> Self {
        self.excludes = patterns
            .iter()
            .map(|p| p.replace('\\', "/").trim_end_matches('/').to_lowercase())
            .collect();
        self.current_dir = current_dir
            .iter()
            .flat_map(|path| comparison_keys(path))
            .collect();
        self
    }

    /// 구분자가 없는 패턴은 폴더 이름 하나와, 있으면 전체 경로(와 그 하위)와 비교한다.
    fn excluded(&self, key: &[String]) -> bool {
        self.excludes.iter().any(|pattern| {
            if pattern.contains('/') {
                let full = format!("{}{}", key[0], key[1..].join("/"));
                glob(pattern, &full) || glob(&format!("{pattern}/*"), &full)
            } else {
                key.iter().any(|part| glob(pattern, part))
            }
        })
    }

    /// 후보 안에서 만난 이름이 보존 대상인가.
    fn keeps_entry(&self, path: &Path, name: &str) -> bool {
        self.protected_name(name)
            || is_git_repository_entry(path, name)
            || self.excluded(&path_key(path))
    }

    fn contains(&self, path: &Path) -> bool {
        let key = path_key(path);
        key.iter().any(|part| self.protected_name(part))
            || self.excluded(&key)
            || self.current_dir.iter().any(|dir| dir.starts_with(&key))
            || self
                .paths
                .iter()
                .any(|protected| key.starts_with(protected) || protected.starts_with(&key))
    }

    fn protected_name(&self, name: &str) -> bool {
        let lower = name.to_lowercase();
        self.names.iter().any(|pattern| glob(pattern, &lower))
            || PROTECTED_EVIDENCE
                .iter()
                .any(|evidence| match evidence.strip_prefix('*') {
                    Some(suffix) => lower.ends_with(suffix),
                    None => lower == *evidence,
                })
    }

    /// 설정의 signature 규칙에 맞는 폴더인가.
    fn has_signature(&self, dir: &Path) -> bool {
        self.signatures.entries.iter().any(|names| {
            names
                .iter()
                .all(|name| fs::symlink_metadata(dir.join(name)).is_ok())
        })
    }

    /// 후보나 그 바깥이 스스로 보호를 선언했거나 설정의 규칙에 맞는가. 안쪽은 `inspect` 가 훑으며 본다.
    fn declared(&self, path: &Path) -> bool {
        marker::outer(path).tmpclean
            || path.ancestors().any(|dir| {
                self.has_signature(dir)
                    || (!self.signatures.root_commits.is_empty()
                        && dir.join(".git").exists()
                        && self.is_protected_repository(dir))
            })
    }

    /// 첫 커밋으로 지정한 저장소인가. 확인하지 못하면 보호한다.
    fn is_protected_repository(&self, dir: &Path) -> bool {
        let output = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["rev-list", "--max-parents=0", "HEAD"])
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .stdin(Stdio::null())
            .output();
        match output {
            Ok(output) if output.status.success() => String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|line| self.signatures.root_commits.iter().any(|c| c == line.trim())),
            _ => true,
        }
    }
}

/// `*`(0자 이상)와 `?`(1자)만 아는 비교.
fn glob(pattern: &str, text: &str) -> bool {
    let (pattern, text): (Vec<_>, Vec<_>) = (pattern.chars().collect(), text.chars().collect());
    let (mut p, mut t, mut star) = (0, 0, None);
    while t < text.len() {
        match pattern.get(p) {
            Some('*') => {
                star = Some((p, t));
                p += 1;
            }
            Some(&c) if c == '?' || c == text[t] => {
                p += 1;
                t += 1;
            }
            _ => {
                let Some((at, matched)) = star else {
                    return false;
                };
                star = Some((at, matched + 1));
                p = at + 1;
                t = matched + 1;
            }
        }
    }
    pattern[p..].iter().all(|&c| c == '*')
}

/// Git 저장소·워크트리의 흔적인가. 병합·커밋·사용 여부를 여기서 확인할 수 없으므로 그 폴더는 지우지 않는다
/// (확인하고 지우는 곳은 scripts/worktree-safety.mjs). 완결된 저장소든, 이어진 저장소가 없어진 워크트리든 같다.
///
/// - `.git`: 저장소 폴더 또는 워크트리의 포인터 파일
/// - `worktrees/<이름>/gitdir`: bare 저장소가 다른 곳의 워크트리를 가리키는 파일
fn is_git_repository_entry(path: &Path, name: &str) -> bool {
    name.eq_ignore_ascii_case(".git")
        || (name == "gitdir"
            && path
                .ancestors()
                .nth(2)
                .and_then(Path::file_name)
                .is_some_and(|dir| dir == "worktrees"))
}

fn forbidden_root(path: &Path, homes: &[Vec<String>]) -> bool {
    path.parent().is_none() || homes.contains(&path_key(path))
}

pub(super) fn prepare(roots: Vec<Root>) -> Result<Vec<ScanRoot>, String> {
    let homes: Vec<_> = ["USERPROFILE", "HOME"]
        .into_iter()
        .filter_map(config::env_path)
        .chain(std::env::home_dir())
        .flat_map(|path| comparison_keys(&path))
        .collect();
    let mut seen = HashSet::new();
    let mut prepared = Vec::new();
    for mut options in roots {
        let absolute = path::absolute(&options.path)
            .map_err(|e| format!("{}: {e}", options.path.display()))?;
        let resolved = fs::canonicalize(&absolute);
        if forbidden_root(&absolute, &homes)
            || resolved
                .as_ref()
                .is_ok_and(|path| forbidden_root(path, &homes))
        {
            return Err(format!(
                "정리 루트로 쓸 수 없는 경로입니다: {}",
                options.path.display()
            ));
        }
        let identity = resolved.as_ref().unwrap_or(&absolute);
        let identity = if cfg!(windows) {
            PathBuf::from(identity.to_string_lossy().to_lowercase())
        } else {
            identity.clone()
        };
        if seen.insert(identity) {
            options.path = absolute;
            prepared.push(ScanRoot { options, resolved });
        }
    }
    Ok(prepared)
}

pub(super) fn run(
    root: &ScanRoot,
    prefixes: Option<&[String]>,
    days: u64,
    now: DateTime<Utc>,
    protected: &Protection,
    dry_run: bool,
    mut report: impl FnMut(&Path, Event),
) {
    let cutoff = i64::try_from(days)
        .ok()
        .and_then(TimeDelta::try_days)
        .and_then(|delta| now.checked_sub_signed(delta));
    let resolved = match &root.resolved {
        Ok(path) => path,
        Err(e) if e.kind() == ErrorKind::NotFound => return,
        Err(e) => {
            report(
                &root.options.path,
                Event::Error(io::Error::new(e.kind(), e.to_string())),
            );
            return;
        }
    };
    let entries = match fs::read_dir(resolved) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return,
        Err(e) => {
            report(&root.options.path, Event::Error(e));
            return;
        }
    };
    let mut candidates = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                let staged = name.starts_with(STAGED_PREFIX);
                let matches = match prefixes {
                    Some(prefixes) => prefixes.iter().any(|prefix| name.starts_with(prefix)),
                    None => config::matches_default_prefix(&name),
                };
                if staged || root.options.all || matches {
                    candidates.push((entry.file_name(), staged));
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => report(&root.options.path, Event::Error(e)),
        }
    }
    candidates.sort_unstable();
    for (name, staged) in candidates {
        let path = resolved.join(&name);
        let display = root.options.path.join(&name);
        match inspect(
            &path,
            &display,
            if staged {
                Age::Ignore
            } else {
                Age::Before(cutoff)
            },
            protected,
            dry_run,
        ) {
            Ok(Some(event)) => report(&display, event),
            Ok(None) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => report(&display, Event::Error(e)),
        }
    }
}

#[derive(Clone, Copy)]
enum Age {
    Before(Option<DateTime<Utc>>),
    Ignore,
}

impl Age {
    fn recent(self, metadata: &fs::Metadata) -> io::Result<bool> {
        match self {
            Self::Before(Some(cutoff)) => Ok(DateTime::<Utc>::from(metadata.modified()?) >= cutoff),
            Self::Before(None) => Ok(true),
            Self::Ignore => Ok(false),
        }
    }
}

fn inspect(
    path: &Path,
    display: &Path,
    age: Age,
    protected: &Protection,
    dry_run: bool,
) -> io::Result<Option<Event>> {
    let metadata = fs::symlink_metadata(path)?;
    if remove::is_link(&metadata) {
        return Ok(Some(Event::Skip("link")));
    }
    if !metadata.is_dir() {
        return Ok(None);
    }
    if protected.contains(path) || protected.contains(display) || protected.declared(path) {
        return Ok(Some(Event::Skip("protected")));
    }
    if age.recent(&metadata)? {
        return Ok(Some(Event::Skip("recent")));
    }
    let mut dirs = vec![path.to_owned()];
    while let Some(dir) = dirs.pop() {
        if protected.has_signature(&dir) {
            return Ok(Some(Event::Skip("protected")));
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if protected.keeps_entry(&entry.path(), &name) {
                return Ok(Some(Event::Skip("protected")));
            }
            if marker::is_marker_name(&name) && marker::declaration(&dir).tmpclean() {
                return Ok(Some(Event::Skip("protected")));
            }
            let metadata = fs::symlink_metadata(entry.path())?;
            if remove::is_link(&metadata) {
                continue;
            }
            if age.recent(&metadata)? {
                return Ok(Some(Event::Skip("recent")));
            }
            if metadata.is_dir() {
                dirs.push(entry.path());
            }
        }
    }
    if dry_run {
        return Ok(Some(Event::WouldRemove));
    }
    // 훑는 동안 선언이 생겼을 수 있다. 지우기 직전에 한 번 더 본다.
    if marker::outer(path).tmpclean {
        return Ok(Some(Event::Skip("protected")));
    }
    Ok(match remove::directory(path)? {
        Outcome::Removed => Some(Event::Removed),
        Outcome::Missing => None,
        Outcome::InUse => Some(Event::Skip("in-use")),
        Outcome::Link => Some(Event::Skip("link")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worktree_exclusions_match_the_worktree_cleanup_rules() {
        let patterns = config::WORKTREE_EXCLUDES
            .map(str::to_owned)
            .into_iter()
            .chain(["proj-x*".into(), "Keep-?".into(), r"X:\work\pinned\".into()])
            .collect();
        let protected =
            Protection::new([]).excluding(patterns, Some(PathBuf::from("/tmp/dt-now/sub")));
        for (path, keep) in [
            ("/tmp/proj-x", true),
            ("/tmp/Proj-X_v2", true),
            ("/tmp/proj-x_v2/dt-inner", true),
            ("/tmp/cargo_target_x", true),
            ("/tmp/dt-cargo_target", false),
            ("/tmp/keep-1", true),
            ("/tmp/keep-12", false),
            ("X:/work/pinned", true),
            ("X:/work/pinned/dt-a", true),
            ("X:/work/pinned-other", false),
            ("/tmp/dt-old", false),
        ] {
            assert_eq!(protected.contains(Path::new(path)), keep, "{path}");
        }
        let cwd = path::absolute("/tmp/dt-now").unwrap();
        assert!(protected.contains(&cwd), "현재 폴더를 품은 후보");
        assert!(
            !protected.contains(&cwd.join("sub").join("dt-child")),
            "현재 폴더 아래는 후보가 될 수 있다"
        );
    }

    #[test]
    fn configured_names_and_evidence_protect_matching_folders() {
        let protected = Protection::new([])
            .matching(vec!["Keep-Me".into(), "*vault*".into()], Signatures::default());
        for (path, keep) in [
            ("/tmp/keep-me/dt-old", true),
            ("/tmp/my-vault-1/dt-old", true),
            ("/tmp/keep-me-not/dt-old", false),
            ("/tmp/dt-old/events.log", true),
            ("/tmp/dt-old/1-reply.txt", true),
            ("/tmp/dt-old", false),
        ] {
            assert_eq!(protected.contains(Path::new(path)), keep, "{path}");
        }
    }
}
