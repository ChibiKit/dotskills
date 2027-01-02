//! 스탬프가 가리키는 커밋. 형식이 맞는 값만 `CommitId` 가 되고, 줄여 적은 값은 어느 커밋인지 하나로 정해질 때만 견준다.
use super::types::*;
use std::str::FromStr;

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
    /// shortcut: 저장소를 열어 보지 않으므로 이슈에 적힌 커밋끼리만 견준다. 적히지 않은 커밋과 앞 일곱 자가 겹치는
    /// 경우까지 막아야 하면 스탬프를 기록할 때 Git 으로 온전한 SHA 를 찾아 적는다.
    #[must_use]
    pub(super) fn resolve<'a>(&'a self, known: &'a [Self]) -> Option<&'a Self> {
        let fits = || known.iter().filter(|commit| commit.0.starts_with(&self.0));
        let full = fits().max_by_key(|commit| commit.0.len()).unwrap_or(self);
        fits().all(|commit| full.0.starts_with(&commit.0)).then_some(full)
    }
}

impl FromStr for CommitId {
    type Err = HubError;

    fn from_str(text: &str) -> HubResult<Self> {
        let sha = text.trim();
        let valid = (Self::MIN..=Self::MAX).contains(&sha.len()) && sha.bytes().all(|byte| byte.is_ascii_hexdigit());
        if valid { Ok(Self(sha.to_ascii_lowercase())) } else { Err(InputProblem::BadCommit.into()) }
    }
}
