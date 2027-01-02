//! 작업본의 지문. 커밋·인덱스·고친 파일의 내용을 해시로만 남기고 경로와 원문은 적지 않는다.
//!
//! `git status` 한 번이면 커밋의 전체 번호와, 커밋과 다른 인덱스 항목의 객체 번호를 모두 안다. 같은 커밋에서 그 밖의 항목은 커밋과 같다.
use super::targets::{inside, real};
use crate::hub::types::PathPattern;
use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

/// 전체 커밋 번호, 또는 아직 첫 커밋이 없음.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeadOid {
    Commit(String),
    Unborn,
}

const UNBORN: &str = "unborn";

impl HeadOid {
    fn parse(text: &str) -> Option<Self> {
        let full = matches!(text.len(), 40 | 64) && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if text == UNBORN { Some(Self::Unborn) } else { full.then(|| Self::Commit(text.to_owned())) }
    }
}

impl Serialize for HeadOid {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(match self {
            Self::Commit(oid) => oid,
            Self::Unborn => UNBORN,
        })
    }
}

impl<'de> Deserialize<'de> for HeadOid {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Self::parse(&String::deserialize(d)?).ok_or_else(|| serde::de::Error::custom("not a full commit id"))
    }
}

/// SHA-256 의 16진수 글. 서로 다른 것의 해시를 견주지 않도록 쓰임마다 칸을 따로 둔다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct Sha(String);

impl Sha {
    pub(super) fn of(bytes: impl AsRef<[u8]>) -> Self {
        Self(format!("{:x}", Sha256::digest(bytes)))
    }

    pub(super) fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for Sha {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = String::deserialize(d)?;
        let valid = text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if valid { Ok(Self(text)) } else { Err(serde::de::Error::custom("not a SHA-256")) }
    }
}

impl FromSql for Sha {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        value.as_str().map(|text| Self(text.to_owned()))
    }
}

/// 한 시점의 작업본.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreePrint {
    /// 같은 저장소의 다른 작업 트리를 가린다.
    pub worktree: Sha,
    pub head_oid: HeadOid,
    pub index_digest: Sha,
    pub dirty_digest: Sha,
}

/// 지문과, 그때 커밋과 달랐던 경로들.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tree {
    pub print: TreePrint,
    /// 허브의 루트 기준. 그 밖의 경로는 이 허브가 맡지 않는다.
    pub changed: Vec<PathPattern>,
}

/// `.git` 이 있는 폴더와 그 작업 트리의 git 폴더. git 을 띄우지 않고 찾는다.
#[derive(Debug, Clone)]
pub struct Repo {
    top: PathBuf,
    git_dir: PathBuf,
}

impl Repo {
    #[must_use]
    pub fn find(root: &Path) -> Option<Self> {
        let root = real(root);
        let top = root.ancestors().find(|dir| dir.join(".git").exists())?;
        let link = top.join(".git");
        let git_dir = if link.is_dir() {
            link
        } else {
            let text = fs::read_to_string(link).ok()?;
            top.join(text.strip_prefix("gitdir:")?.trim())
        };
        Some(Self { top: top.to_owned(), git_dir })
    }

    /// 지금 브랜치의 이름. 커밋을 바로 꺼냈으면 없다.
    #[must_use]
    pub fn branch(&self) -> Option<String> {
        let head = fs::read_to_string(self.git_dir.join("HEAD")).ok()?;
        Some(head.trim().strip_prefix("ref: refs/heads/")?.to_owned())
    }

    /// 다른 작업 트리와 겹치지 않는 이름. 경로는 해시로만 남긴다.
    #[must_use]
    pub fn worktree(&self) -> Sha {
        let top = self.top.to_string_lossy().replace('\\', "/");
        Sha::of(if cfg!(windows) { top.to_lowercase() } else { top })
    }

    /// 읽는 사이 바뀌었으면 어느 시점의 것도 아니므로 주지 않는다.
    pub fn stable(&self, root: &Path, db: &Path) -> io::Result<Tree> {
        let (first, second) = (self.capture(root, db)?, self.capture(root, db)?);
        if first == second { Ok(first) } else { Err(io::Error::other("the work tree changed while it was read")) }
    }

    /// `db` 는 허브의 파일이다. 허브가 쓰는 파일은 세지 않는다.
    pub fn capture(&self, root: &Path, db: &Path) -> io::Result<Tree> {
        let mut command = Command::new("git");
        command.arg("-C").arg(&self.top).args(["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames"]);
        // 훅을 부른 쪽이 다른 저장소를 가리켜 두었을 수 있다.
        for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
            command.env_remove(name);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let done = command.stdin(Stdio::null()).stderr(Stdio::null()).output()?;
        if !done.status.success() {
            return Err(io::Error::other("git status failed"));
        }
        let (root, db) = (real(root), real(db));
        self.read(&done.stdout, &|path| is_hub_file(&db, path), &|path| inside(&root, path)?.parse().ok())
    }

    fn read(&self, status: &[u8], skip: &dyn Fn(&Path) -> bool, locate: &dyn Fn(&Path) -> Option<PathPattern>) -> io::Result<Tree> {
        let broken = || io::Error::other("unexpected git status output");
        let (mut head, mut index, mut dirty, mut changed) = (None, Vec::new(), Vec::new(), Vec::new());
        for line in status.split(|b| *b == 0).filter(|line| !line.is_empty()) {
            if let Some(oid) = line.strip_prefix(b"# branch.oid ") {
                let oid = std::str::from_utf8(oid).map_err(|_| broken())?;
                head = if oid == "(initial)" { Some(HeadOid::Unborn) } else { HeadOid::parse(oid) };
                continue;
            }
            // `1 XY sub mH mI mW hH hI 경로`, `u XY sub m1 m2 m3 mW h1 h2 h3 경로`, `? 경로`
            let fields = match line[0] {
                b'#' | b'!' => continue,
                b'1' => 8,
                b'u' => 10,
                b'?' => 1,
                _ => return Err(broken()),
            };
            let parts: Vec<&[u8]> = line.splitn(fields + 1, |b| *b == b' ').collect();
            let [meta @ .., name] = parts.as_slice() else { return Err(broken()) };
            if meta.len() != fields {
                return Err(broken());
            }
            let path = self.top.join(os(name));
            if skip(&path) {
                continue;
            }
            changed.extend(locate(&path));
            let entry = |parts: &[&[u8]], tail: &[u8]| [&parts.join(&b' ')[..], b" ", name, b"\0", tail, b"\0"].concat();
            match meta {
                [b"1", state, sub, _, mode, worktree_mode, _, object] => {
                    if state.first() != Some(&b'.') {
                        index.push(entry(&[&state[..1], mode, object], b""));
                    }
                    if state.get(1) != Some(&b'.') {
                        dirty.push(entry(&[&state[1..], sub, worktree_mode], content(&path)?.as_str().as_bytes()));
                    }
                }
                [b"u", rest @ ..] => {
                    index.push(entry(rest, b""));
                    dirty.push(entry(&[b"u"], content(&path)?.as_str().as_bytes()));
                }
                _ => dirty.push(entry(&[b"?"], content(&path)?.as_str().as_bytes())),
            }
        }
        index.sort_unstable();
        dirty.sort_unstable();
        Ok(Tree {
            print: TreePrint {
                worktree: self.worktree(),
                head_oid: head.ok_or_else(broken)?,
                index_digest: Sha::of(index.concat()),
                dirty_digest: Sha::of(dirty.concat()),
            },
            changed,
        })
    }
}

/// 데이터베이스와 SQLite 의 보조 파일, 산출물 폴더.
fn is_hub_file(db: &Path, path: &Path) -> bool {
    let (Some(dir), Some(name)) = (db.parent(), db.file_name()) else { return false };
    let Some(rel) = inside(dir, path) else { return false };
    let name = name.to_string_lossy();
    ["", "-wal", "-shm", "-journal"].iter().any(|end| rel == format!("{name}{end}"))
        || rel.split('/').next() == Some(crate::hub::store::ARTIFACT_DIR)
}

/// 파일 내용의 해시. 없어진 파일·링크·폴더(하위 저장소)는 서로 다른 글을 해시한다.
fn content(path: &Path) -> io::Result<Sha> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => return Ok(Sha::of("absent")),
        Err(error) => return Err(error),
    };
    if meta.is_symlink() {
        return Ok(Sha::of(format!("link {}", fs::read_link(path)?.to_string_lossy())));
    }
    if meta.is_dir() {
        return Ok(Sha::of("folder"));
    }
    let mut hasher = Sha256::new();
    hasher.update(b"file ");
    io::copy(&mut fs::File::open(path)?, &mut hasher)?;
    Ok(Sha(format!("{:x}", hasher.finalize())))
}

#[cfg(unix)]
fn os(name: &[u8]) -> OsString {
    std::os::unix::ffi::OsStringExt::from_vec(name.to_vec())
}

#[cfg(not(unix))]
fn os(name: &[u8]) -> OsString {
    // Windows 의 git 은 언제나 UTF-8 로 적는다.
    String::from_utf8_lossy(name).into_owned().into()
}
