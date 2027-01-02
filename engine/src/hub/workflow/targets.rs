//! 도구 호출이 바꾸는 것(`Plan`)과, 그 경로가 어느 프로젝트의 것인지(`Place`).
use super::input::Dispatch;
use crate::hub::{store::DEFAULT_DB, types::PathPattern};
use std::{
    env, fs, io,
    path::{Component, Path, PathBuf},
};

/// 쓰는 범위를 알 수 없는 까닭. `vars.detail` 로 나간다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unclear {
    /// 어느 파일을 쓰는지 읽을 수 없다.
    Scope,
    /// 셸의 구문을 읽을 수 없다.
    Syntax,
    /// 커밋과 다른 변경이 한 호출에 있다.
    CompoundCommit,
    /// 허브를 쓰는 프로젝트 여러 곳에 걸쳐 있다.
    ManyRoots,
}

impl Unclear {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Scope => "SCOPE",
            Self::Syntax => "SYNTAX",
            Self::CompoundCommit => "COMPOUND_COMMIT",
            Self::ManyRoots => "MANY_ROOTS",
        }
    }
}

/// 호출 하나가 하는 일.
#[derive(Debug, Clone, Default)]
pub struct Plan {
    pub dispatches: Vec<Dispatch>,
    /// 절대 경로. 글롭일 수 있다.
    pub writes: Vec<PathBuf>,
    /// 인덱스나 작업본을 통째로 바꾸는 폴더. 바뀌는 경로는 git 이 아는 변경 목록으로 본다.
    pub trees: Vec<PathBuf>,
    /// 커밋하는 폴더.
    pub commits: Vec<PathBuf>,
    pub unclear: Option<Unclear>,
}

impl Plan {
    pub(super) fn is_empty(&self) -> bool {
        let Self { dispatches, writes, trees, commits, unclear } = self;
        dispatches.is_empty() && writes.is_empty() && trees.is_empty() && commits.is_empty() && unclear.is_none()
    }

    /// 파일이나 인덱스를 바꾸는가. 위임과 커밋은 세지 않는다.
    pub(super) fn changes_files(&self) -> bool {
        !self.trees.is_empty() || !self.writes.is_empty() || self.unclear.is_some()
    }

    /// 처음 것이 까닭이다.
    pub(super) fn unclear(&mut self, why: Unclear) {
        self.unclear.get_or_insert(why);
    }

    pub(super) fn write(&mut self, cwd: &Path, path: &str) {
        self.writes.push(absolute(cwd, path));
    }

    pub(super) fn merge(&mut self, other: Self) {
        let Self { dispatches, writes, trees, commits, unclear } = other;
        for dispatch in dispatches {
            if !self.dispatches.contains(&dispatch) {
                self.dispatches.push(dispatch);
            }
        }
        self.writes.extend(writes);
        self.trees.extend(trees);
        // 한 명령을 두 문법으로 읽은 것이므로 더하지 않는다.
        if commits.len() > self.commits.len() {
            self.commits = commits;
        }
        self.unclear = self.unclear.or(unclear);
    }
}

/// `*** Add File: a` 꼴의 패치가 건드리는 경로. 옮기면 앞뒤를 모두 준다.
pub(super) fn patch_targets(patch: &str) -> impl Iterator<Item = &str> {
    const HEADS: &[&str] = &["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "];
    patch.lines().filter_map(|line| HEADS.iter().find_map(|head| line.strip_prefix(head))).map(str::trim).filter(|path| !path.is_empty())
}

pub(super) fn home() -> Option<PathBuf> {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|home| !home.is_empty()).map(PathBuf::from)
}

/// `.` 과 `..` 를 글자로만 푼다. 아직 없는 파일도 다뤄야 하므로 디스크를 보지 않는다.
pub(super) fn absolute(cwd: &Path, text: &str) -> PathBuf {
    let text = text.trim();
    let mut path = match text.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            home().map_or_else(|| PathBuf::from(text), |home| home.join(rest.trim_start_matches(['/', '\\'])))
        }
        _ => PathBuf::from(text),
    };
    // Git Bash 는 `C:/repo` 를 `/c/repo` 로 적는다.
    if cfg!(windows) {
        let bytes = text.as_bytes();
        if bytes.len() >= 2 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes.get(2).is_none_or(|b| *b == b'/') {
            path = PathBuf::from(format!("{}:/{}", bytes[1] as char, text.get(3..).unwrap_or_default()));
        }
    }
    let mut out = PathBuf::new();
    for part in cwd.join(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Prefix(_) | Component::RootDir | Component::Normal(_) => out.push(part),
        }
    }
    out
}

/// 링크와 대소문자·짧은 이름이 달라도 같은 글이 되게 한다. 없는 뒷부분은 적힌 그대로 붙인다.
pub(super) fn real(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(found) = fs::canonicalize(at) {
            return rest.iter().rev().fold(found, |path, part| path.join(part));
        }
        let (Some(parent), Some(name)) = (at.parent(), at.file_name()) else { return path.to_owned() };
        rest.push(name);
        at = parent;
    }
}

/// `root` 기준의 `/` 경로. 루트 자신이면 빈 글이고, 밖이면 없다. 둘 다 `real` 을 거친 값이어야 한다.
pub(super) fn inside(root: &Path, path: &Path) -> Option<String> {
    let mut parts = path.components();
    for base in root.components() {
        let part = parts.next()?;
        let same = if cfg!(windows) { part.as_os_str().to_string_lossy().to_lowercase() == base.as_os_str().to_string_lossy().to_lowercase() } else { part == base };
        if !same {
            return None;
        }
    }
    Some(parts.map(|part| part.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
}

/// 허브 데이터베이스가 있는가. 없는 것과 볼 수 없는 것을 가린다.
pub(super) fn has_hub(db: &Path) -> io::Result<bool> {
    present(fs::metadata(db).map(drop))
}

/// `dir` 이나 가장 가까운 윗폴더 가운데 허브의 루트. 볼 수 없는 곳도 허브로 보아, 여는 쪽이 읽지 못한다고 알린다.
pub(super) fn hub_above(dir: &Path) -> Option<&Path> {
    // 파일이나 없는 경로 밑에는 허브가 있을 수 없는데, 물으면 `NotFound` 가 아닌 오류가 나기도 한다.
    dir.ancestors().filter(|dir| dir.is_dir()).find(|dir| !matches!(has_hub(&dir.join(DEFAULT_DB)), Ok(false)))
}

fn present(seen: io::Result<()>) -> io::Result<bool> {
    match seen {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// 쓰는 경로 하나의 자리.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Place {
    Inside(PathPattern),
    /// 루트 전체.
    Whole,
    /// 허브를 쓰는 다른 프로젝트.
    Elsewhere(PathBuf),
    /// 허브가 없는 곳. 검사하지 않는다.
    Free,
}

/// 계획의 경로들을 `root` 기준으로 나눈 것.
#[derive(Debug, Default)]
pub(super) struct Placed {
    pub paths: Vec<PathPattern>,
    /// 이 프로젝트의 작업본을 통째로 바꾼다.
    pub tree: bool,
    pub commits: bool,
    pub elsewhere: Vec<PathBuf>,
}

impl Placed {
    pub(super) fn is_empty(&self) -> bool {
        self.paths.is_empty() && !self.tree && !self.commits
    }

    fn other(&mut self, dir: PathBuf) {
        if !self.elsewhere.contains(&dir) {
            self.elsewhere.push(dir);
        }
    }
}

fn place(root: &Path, path: &Path) -> Result<Place, Unclear> {
    let path = real(path);
    match inside(root, &path) {
        Some(rel) if rel.is_empty() => Ok(Place::Whole),
        Some(rel) => rel.parse().map(Place::Inside).map_err(|_| Unclear::Scope),
        None => {
            Ok(hub_above(&path).map_or(Place::Free, |dir| Place::Elsewhere(dir.to_owned())))
        }
    }
}

pub(super) fn place_all(root: &Path, plan: &Plan) -> Result<Placed, Unclear> {
    let mut out = Placed::default();
    for path in &plan.writes {
        match place(root, path)? {
            Place::Inside(path) if out.paths.contains(&path) => {}
            Place::Inside(path) => out.paths.push(path),
            Place::Whole => out.paths.push("**".parse().map_err(|_| Unclear::Scope)?),
            Place::Elsewhere(dir) => out.other(dir),
            Place::Free => {}
        }
    }
    for (dirs, commits) in [(&plan.trees, false), (&plan.commits, true)] {
        for dir in dirs {
            match place(root, dir)? {
                Place::Inside(_) | Place::Whole if commits => out.commits = true,
                Place::Inside(_) | Place::Whole => out.tree = true,
                Place::Elsewhere(dir) => out.other(dir),
                Place::Free => {}
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patches_name_both_ends_of_a_move() {
        let patch = "*** Begin Patch\n*** Update File: a.rs\n*** Move to: b.rs\n@@\n-x\n+*** Add File: no\n*** Delete File: c.rs\n*** End Patch";
        assert_eq!(patch_targets(patch).collect::<Vec<_>>(), ["a.rs", "b.rs", "c.rs"]);
    }

    #[test]
    fn only_a_missing_file_means_no_hub() {
        assert_eq!(present(Err(io::ErrorKind::NotFound.into())).ok(), Some(false));
        for kind in [io::ErrorKind::NotADirectory, io::ErrorKind::PermissionDenied, io::ErrorKind::Other] {
            assert_eq!(present(Err(kind.into())).map_err(|e| e.kind()), Err(kind));
        }
    }

    /// Windows 는 이 상황을 `NotFound` 로 알린다.
    #[cfg(unix)]
    #[test]
    fn a_file_in_the_way_is_not_an_absent_hub() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(".dotskills"), "").unwrap();
        fs::write(dir.path().join("a.rs"), "").unwrap();
        assert!(has_hub(&dir.path().join(DEFAULT_DB)).is_err());
        assert_eq!(hub_above(&dir.path().join("a.rs")), Some(dir.path()));
    }

    #[test]
    fn places_paths_by_project() {
        let dir = tempfile::tempdir().unwrap();
        let (mine, other, free) = (dir.path().join("mine"), dir.path().join("other"), dir.path().join("free"));
        for root in [&mine, &other] {
            fs::create_dir_all(root.join(".dotskills")).unwrap();
            fs::write(root.join(DEFAULT_DB), "").unwrap();
        }
        fs::create_dir(&free).unwrap();
        let root = real(&mine);
        let at = |path: &str| place(&root, &absolute(&mine, path));
        assert_eq!(at("src/../a b.rs"), Ok(Place::Inside("a b.rs".parse().unwrap())));
        assert_eq!(at("new/deep/*.rs"), Ok(Place::Inside("new/deep/*.rs".parse().unwrap())));
        assert_eq!(at("."), Ok(Place::Whole));
        assert_eq!(at("../free/x"), Ok(Place::Free));
        assert_eq!(at("../free/*.rs"), Ok(Place::Free));
        assert_eq!(at("../other/src/x"), Ok(Place::Elsewhere(real(&other))));
        assert_eq!(at("a{b"), Err(Unclear::Scope));
        if cfg!(windows) {
            assert_eq!(absolute(Path::new("D:/x"), "/c/repo/a"), PathBuf::from("C:/repo/a").components().collect::<PathBuf>());
        }
    }
}
