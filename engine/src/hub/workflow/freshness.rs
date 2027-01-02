//! 체크포인트가 지금의 명세·지시·작업본과 같은가. `hub checkpoint --auto` 가 남긴 `syncV1` 만 증거로 본다.
use super::{
    fingerprint::{Repo, Sha, Tree, TreePrint},
    reader::BriefHash,
};
use crate::hub::{
    sql::{nodes_of_spec, text},
    types::*,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// 명세의 판 번호. 설정 파일의 판(`SettingsVersion`)과 섞이지 않는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SpecVersion(i64);

/// 지금의 명세. 초안을 고친 것도 드러나도록 승인본이 아니라 현재 행과 노드를 해시한다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecBasis {
    pub spec_id: SpecId,
    pub base_version: SpecVersion,
    pub spec_digest: Sha,
}

impl SpecBasis {
    pub(in crate::hub) fn of(conn: &Connection, spec: &Spec) -> HubResult<Self> {
        let whole = (spec, nodes_of_spec(conn, spec.id)?);
        Ok(Self { spec_id: spec.id, base_version: SpecVersion(spec.version), spec_digest: Sha::of(text(&whole)) })
    }
}

/// 체크포인트 이벤트의 `syncV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncV1 {
    /// 명세와 이어지지 않은 이슈면 세 칸이 모두 없다.
    #[serde(flatten)]
    pub spec: Option<SpecBasis>,
    #[serde(flatten)]
    pub tree: TreePrint,
}

/// 체크포인트를 찍는 쪽이 부른다. 저장소가 아니거나 읽는 사이 바뀌면 증거를 주지 않는다.
#[must_use]
pub fn evidence(root: &Path, db: &Path) -> Option<TreePrint> {
    Repo::find(root)?.stable(root, db).ok().map(|tree| tree.print)
}

/// 이 작업 트리에서 마지막으로 남긴 자동 체크포인트.
#[derive(Debug, Clone)]
pub struct Baseline {
    pub sync: SyncV1,
    pub brief: BriefHash,
    pub at: String,
}

/// 처음 어긋난 것.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drift {
    NoCheckpoint,
    Spec,
    Brief,
    Head,
    Tree,
}

impl Drift {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::NoCheckpoint => "NO_CHECKPOINT",
            Self::Spec => "SPEC_CHANGED",
            Self::Brief => "BRIEF_CHANGED",
            Self::Head => "HEAD_MOVED",
            Self::Tree => "TREE_CHANGED",
        }
    }
}

/// `brief` 가 없으면 견주지 않는다. 이슈를 끝내면 상태가 바뀌어 지시의 해시도 바뀐다.
pub(super) fn drift(baseline: Option<&Baseline>, spec: Option<&SpecBasis>, brief: Option<&BriefHash>, tree: &Tree) -> Option<Drift> {
    let Some(Baseline { sync, brief: seen, at: _ }) = baseline else { return Some(Drift::NoCheckpoint) };
    let TreePrint { worktree, head_oid, index_digest, dirty_digest } = &sync.tree;
    let now = &tree.print;
    if *worktree != now.worktree {
        Some(Drift::NoCheckpoint)
    } else if sync.spec.as_ref() != spec {
        Some(Drift::Spec)
    } else if brief.is_some_and(|brief| brief != seen) {
        Some(Drift::Brief)
    } else if *head_oid != now.head_oid {
        Some(Drift::Head)
    } else if (index_digest, dirty_digest) != (&now.index_digest, &now.dirty_digest) {
        Some(Drift::Tree)
    } else {
        None
    }
}
