//! 내 범위와 다른 이슈의 범위가 겹치는가. 겹침의 뜻은 `PathPattern::overlaps_in` 이 정한다.
use crate::hub::types::{IssueId, PathPattern};

/// 상대가 그 경로를 어떻게 쥐고 있는가. 푸는 명령이 다르다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Held {
    /// 진행 중인 이슈에 적은 소유 범위.
    Declared,
    /// 놓지 않은 예약.
    Claimed,
}

/// 내 쪽의 무엇이 겹쳤는가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mine {
    Declared,
    /// 이 호출이 쓰거나 이미 고쳐 둔 경로.
    Written,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Clash {
    pub other: IssueId,
    /// 상대의 경로.
    pub path: PathPattern,
    pub held: Held,
    pub mine: Mine,
}

pub(super) fn clash<'a>(
    mine: &[(&PathPattern, Mine)],
    others: impl Iterator<Item = (IssueId, &'a PathPattern, Held)>,
    is_dir: impl Fn(&str) -> bool,
) -> Option<Clash> {
    others.into_iter().find_map(|(other, theirs, held)| {
        let (_, mine) = mine.iter().find(|(path, _)| path.overlaps_in(theirs, &is_dir))?;
        Some(Clash { other, path: theirs.clone(), held, mine: *mine })
    })
}
