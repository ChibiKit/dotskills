//! 스탬프가 가리키는 커밋. 형식이 맞는 값만 `CommitId` 가 되고, 허브가 Git 저장소 안에 있으면 그 저장소에 실제로 있는 커밋만 받는다.
//! 저장소 밖에서는 확인할 곳이 없으므로, 줄여 적은 값이 어느 커밋인지 하나로 정해질 때만 견준다.
use super::types::*;
use crate::hook::paths;
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    str::FromStr,
    thread,
};

/// 커밋의 SHA 나 그 앞부분. 소문자로 맞춘다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitId(String);

impl CommitId {
    /// Git 이 줄여 적는 기본 길이. 이보다 짧으면 다른 커밋과 쉽게 겹친다.
    pub const MIN: usize = 7;
    /// SHA-256 저장소의 온전한 길이. SHA-1 은 40자다.
    pub const MAX: usize = 64;

    /// `known` 에서 이 값으로 시작하는 가장 긴 커밋. 그런 커밋이 서로 다른 둘이면 어느 쪽인지 알 수 없어 `None` 이다.
    ///
    /// `CommitSource` 가 Git 으로 찾은 커밋은 모두 온전한 SHA 라서 같은 값끼리만 맞는다. 줄인 값은 저장소 밖에서만 남는다.
    #[must_use]
    pub(super) fn resolve<'a>(&'a self, known: &'a [Self]) -> Option<&'a Self> {
        let fits = || known.iter().filter(|commit| commit.0.starts_with(&self.0));
        let full = fits().max_by_key(|commit| commit.0.len()).unwrap_or(self);
        fits().all(|commit| full.0.starts_with(&commit.0)).then_some(full)
    }

    #[must_use]
    pub(super) fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for CommitId {
    type Err = HubError;

    fn from_str(text: &str) -> HubResult<Self> {
        let sha = text.trim();
        // 0 만 이어진 값은 Git 이 '없음'을 적는 자리표시다.
        let valid = (Self::MIN..=Self::MAX).contains(&sha.len()) && sha.bytes().all(|byte| byte.is_ascii_hexdigit()) && sha.bytes().any(|byte| byte != b'0');
        if valid { Ok(Self(sha.to_ascii_lowercase())) } else { Err(InputProblem::BadCommit.into()) }
    }
}

/// 커밋이 실제로 있는지 확인할 곳. 앞 폴더부터 보아 처음 만나는 Git 저장소를 쓴다.
pub(super) struct CommitSource {
    folders: [PathBuf; 2],
}

impl CommitSource {
    pub(super) fn new(folders: [PathBuf; 2]) -> Self {
        Self { folders }
    }

    /// 기록할 커밋 하나. 줄여 적었으면 온전한 SHA 로 바꾼다.
    pub(super) fn find(&self, commit: CommitId) -> HubResult<CommitId> {
        let found = self.confirm(&[Some(commit.clone())])?.pop().flatten();
        found.ok_or_else(|| InputProblem::UnknownCommit { commit: commit.0 }.into())
    }

    /// 저장소에 있는 커밋만 온전한 SHA 로 바꿔 같은 자리에 돌려준다. 저장소 밖이면 받은 그대로다.
    /// Git 을 실행하지 못하거나 Git 이 저장소를 읽지 못하면 확인하지 못한 것이므로 오류다.
    pub(super) fn confirm(&self, named: &[Option<CommitId>]) -> HubResult<Vec<Option<CommitId>>> {
        if named.iter().all(Option::is_none) {
            return Ok(named.to_vec());
        }
        let Some(root) = self.folders.iter().find_map(|folder| paths::git_root(&paths::absolute(&folder.to_string_lossy()))) else {
            return Ok(named.to_vec());
        };
        let mut found = commits_in(&root, named.iter().flatten())?.into_iter();
        Ok(named.iter().map(|name| name.as_ref().and_then(|_| found.next().flatten())).collect())
    }
}

/// `names` 마다 Git 이 찾은 커밋. 없거나, 파일·폴더처럼 커밋이 아니거나, 여럿에 맞으면 `None` 이다.
fn commits_in<'a>(root: &Path, names: impl Iterator<Item = &'a CommitId>) -> HubResult<Vec<Option<CommitId>>> {
    let names: Vec<&CommitId> = names.collect();
    let failed = |why: &str| HubError::Io { message: format!("git could not check the commit: {}", why.trim()) };
    let mut git = Command::new("git");
    git.arg("-C").arg(root).args(["--no-replace-objects", "cat-file", "--batch-check=%(objectname) %(objecttype)"]);
    // 훅 안에서 불리면 이 값들이 다른 저장소를 가리킬 수 있다.
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"] {
        git.env_remove(name);
    }
    // 일부만 받은 저장소라도 확인하느라 네트워크를 쓰지 않는다.
    git.env("GIT_NO_LAZY_FETCH", "1");
    let mut child = git.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|error| failed(&error.to_string()))?;
    let asked: String = names.iter().map(|name| format!("{}^{{commit}}\n", name.0)).collect();
    let mut input = child.stdin.take().expect("stdin is piped");
    // 답이 많으면 Git 이 먼저 막힐 수 있어 쓰기와 읽기를 나란히 한다. 쓰다 실패하면 Git 의 종료 코드나 답의 수로 드러난다.
    let writer = thread::spawn(move || drop(input.write_all(asked.as_bytes())));
    let out = child.wait_with_output()?;
    let _ = writer.join();
    let text = String::from_utf8_lossy(&out.stdout);
    let lines: Vec<&str> = text.lines().collect();
    if !out.status.success() || lines.len() != names.len() {
        return Err(failed(&String::from_utf8_lossy(&out.stderr)));
    }
    // 이름이 SHA 처럼 생긴 가지나 커밋을 가리키는 태그는 다른 SHA 로 풀리므로 앞부분이 같아야 한다.
    let read = |(name, line): (&&CommitId, &str)| {
        let full: CommitId = line.strip_suffix(" commit")?.parse().ok()?;
        full.0.starts_with(&name.0).then_some(full)
    };
    Ok(names.iter().zip(lines).map(read).collect())
}
