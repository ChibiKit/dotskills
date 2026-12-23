//! 프로젝트가 스스로 적는 보호 선언(`.dotskills-protect`, `.dotskills.json`)을 읽는다.
//!
//! `scripts/protect-marker.mjs` 와 같은 규칙이며 `tests/fixtures/protect-vectors.json` 이 두 구현을 대조한다.
//! 선언은 보호를 더하기만 하고, 읽거나 해석할 수 없으면 두 정리기 모두에서 보호한다.
use super::remove::is_link;
use serde_json::{Map, Value};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

const PROTECT_FILE: &str = ".dotskills-protect";
const DECLARATION_FILE: &str = ".dotskills.json";
const MAX_DECLARATION_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Copy, Default)]
pub(super) struct Declaration {
    /// 완전 보호. 상위 폴더에서도 두 정리기 모두에 물려준다.
    full: bool,
    tmpclean: bool,
    worktree_cleanup: bool,
    pub(super) disposable: bool,
}

const FULL: Declaration = Declaration {
    full: true,
    tmpclean: true,
    worktree_cleanup: true,
    disposable: false,
};

impl Declaration {
    pub(super) fn tmpclean(self) -> bool {
        self.tmpclean
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Verdict {
    pub(super) tmpclean: bool,
    pub(super) worktree_cleanup: bool,
}

const BOTH: Verdict = Verdict {
    tmpclean: true,
    worktree_cleanup: true,
};

impl Verdict {
    fn or(self, other: Self) -> Self {
        Self {
            tmpclean: self.tmpclean || other.tmpclean,
            worktree_cleanup: self.worktree_cleanup || other.worktree_cleanup,
        }
    }
}

impl From<Declaration> for Verdict {
    fn from(own: Declaration) -> Self {
        Self {
            tmpclean: own.tmpclean,
            worktree_cleanup: own.worktree_cleanup,
        }
    }
}

fn lstat(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(None),
        Err(e) => Err(e),
    }
}

fn flag(holder: &Map<String, Value>, key: &str) -> Option<bool> {
    holder.get(key).map_or(Some(false), Value::as_bool)
}

/// 해석할 수 없으면 `None`.
fn parse(text: &str) -> Option<Declaration> {
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let object = value.as_object()?;
    let empty = Map::new();
    let section = |key: &str| object.get(key).map_or(Some(&empty), Value::as_object);
    let full = flag(object, "protect")?;
    let tmpclean = flag(section("tmpclean")?, "protected")?;
    let disposable = flag(section("tmpclean")?, "disposable")?;
    let worktree_cleanup = flag(section("worktreeCleanup")?, "protected")?;
    Some(if full {
        FULL
    } else {
        Declaration {
            full,
            tmpclean,
            worktree_cleanup,
            disposable: disposable && !tmpclean,
        }
    })
}

/// 폴더 하나가 직접 적은 선언.
pub(super) fn declaration(dir: &Path) -> Declaration {
    let read = || -> io::Result<Declaration> {
        if lstat(&dir.join(PROTECT_FILE))?.is_some() {
            return Ok(FULL);
        }
        let file = dir.join(DECLARATION_FILE);
        let Some(metadata) = lstat(&file)? else {
            return Ok(Declaration::default());
        };
        if is_link(&metadata) || !metadata.is_file() || metadata.len() > MAX_DECLARATION_BYTES {
            return Ok(FULL);
        }
        Ok(parse(&fs::read_to_string(file)?).unwrap_or(FULL))
    };
    read().unwrap_or(FULL)
}

pub(super) fn is_marker_name(name: &str) -> bool {
    name.eq_ignore_ascii_case(PROTECT_FILE) || name.eq_ignore_ascii_case(DECLARATION_FILE)
}

/// Windows 의 `\\?\C:\` 표기에서는 `/` 와 `..` 이 풀리지 않으므로 보통 표기로 바꾼다.
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path.to_owned(),
    }
}

/// `base` 를 기준으로 풀고 `.` 과 `..` 을 글자로 정리한다.
fn resolve(base: &Path, text: &str) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for part in plain(base).join(text).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            part => out.push(part),
        }
    }
    out
}

/// `.git` 파일이 가리키는 공통 저장소의 루트(`git rev-parse --git-common-dir` 와 같은 값에서 얻는다).
/// `.git` 이 없거나 폴더면 `None`, 가리키는 곳을 풀 수 없으면 오류.
fn common_repository_root(dir: &Path) -> io::Result<Option<PathBuf>> {
    let dot_git = dir.join(".git");
    match lstat(&dot_git)? {
        None => return Ok(None),
        Some(metadata) if metadata.is_dir() => return Ok(None),
        Some(_) => {}
    }
    let invalid = || io::Error::new(ErrorKind::InvalidData, ".git 파일을 해석할 수 없습니다");
    let text = fs::read_to_string(&dot_git)?;
    let pointer = text
        .lines()
        .find_map(|line| line.strip_prefix("gitdir:"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(invalid)?;
    let git_dir = resolve(dir, pointer);
    if !fs::metadata(&git_dir)?.is_dir() {
        return Err(invalid());
    }
    let common_file = git_dir.join("commondir");
    let common = match lstat(&common_file)? {
        Some(_) => resolve(&git_dir, fs::read_to_string(common_file)?.trim()),
        None => git_dir,
    };
    let is_dot_git = common
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(".git"));
    Ok(Some(match common.parent() {
        Some(parent) if is_dot_git => parent.to_owned(),
        _ => common,
    }))
}

/// 상위 폴더에서 물려받는 것: tmpclean 은 자기 보호 선언까지, 워크트리 정리는 완전 보호만.
fn inherited(dir: &Path) -> Verdict {
    dir.ancestors()
        .skip(1)
        .map(declaration)
        .fold(Verdict::default(), |all, own| {
            all.or(Verdict {
                tmpclean: own.tmpclean,
                worktree_cleanup: own.full,
            })
        })
}

/// 폴더 자신·상위 폴더·공통 저장소 루트의 선언. 안쪽은 보지 않는다.
pub(super) fn outer(dir: &Path) -> Verdict {
    let mut verdict = inherited(dir).or(declaration(dir).into());
    for current in dir.ancestors() {
        match common_repository_root(current) {
            Ok(None) => {}
            Ok(Some(main)) => {
                verdict = verdict.or(declaration(&main).into()).or(inherited(&main));
            }
            Err(_) => return BOTH,
        }
    }
    verdict
}

/// 안쪽 폴더의 선언까지 합친 최종 판정. 링크는 따라가지 않으며, 읽지 못한 폴더가 있으면 보호한다.
pub(super) fn verdict(dir: &Path) -> Verdict {
    let walk = || -> io::Result<Verdict> {
        let mut verdict = outer(dir);
        let mut dirs = vec![dir.to_owned()];
        while let Some(current) = dirs.pop() {
            for entry in fs::read_dir(&current)? {
                let entry = entry?;
                if is_marker_name(&entry.file_name().to_string_lossy()) {
                    verdict = verdict.or(declaration(&current).into());
                    continue;
                }
                let metadata = fs::symlink_metadata(entry.path())?;
                if metadata.is_dir() && !is_link(&metadata) {
                    dirs.push(entry.path());
                }
            }
        }
        Ok(verdict)
    };
    walk().unwrap_or(BOTH)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(["-c", "core.autocrlf=false"])
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git 실행");
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn shared_vectors_match_the_worktree_cleanup_rules() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/protect-vectors.json");
        let spec: Value = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
        let vectors = spec["vectors"].as_array().unwrap();
        assert!(!vectors.is_empty());
        for vector in vectors {
            let name = vector["name"].as_str().unwrap();
            let base = tempfile::Builder::new()
                .prefix("dotskills-test-")
                .tempdir()
                .unwrap();
            let at = |rel: &str| base.path().join(rel);
            if let Some(repo) = vector["repository"].as_object() {
                let main = at(repo["main"].as_str().unwrap());
                fs::create_dir_all(&main).unwrap();
                git(&main, &["init", "--quiet"]);
                git(&main, &["commit", "--quiet", "--allow-empty", "-m", "init"]);
                let linked = at(repo["worktree"].as_str().unwrap());
                fs::create_dir_all(linked.parent().unwrap()).unwrap();
                let linked = linked.to_string_lossy().into_owned();
                git(&main, &["worktree", "add", "--quiet", "--detach", &linked]);
            }
            for dir in vector["dirs"].as_array().into_iter().flatten() {
                fs::create_dir_all(at(dir.as_str().unwrap())).unwrap();
            }
            for (rel, content) in vector["files"].as_object().into_iter().flatten() {
                let path = at(rel);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, content.as_str().unwrap()).unwrap();
            }
            let expected = Verdict {
                tmpclean: vector["expect"]["tmpclean"].as_bool().unwrap(),
                worktree_cleanup: vector["expect"]["worktreeCleanup"].as_bool().unwrap(),
            };
            let candidate = at(vector["candidate"].as_str().unwrap());
            assert_eq!(verdict(&candidate), expected, "{name}");
            // 정리 루트는 정규화한 경로(Windows 에서는 \\?\ 표기)로 들어온다.
            let resolved = fs::canonicalize(&candidate).unwrap();
            assert_eq!(verdict(&resolved), expected, "{name} (정규 경로)");
        }
    }
}
