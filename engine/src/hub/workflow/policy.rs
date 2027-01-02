//! 네 게이트의 판정. Issue → Spec → Freshness → Conflict·Ownership 순서로 보고 처음 어긋난 것 하나만 알린다.
use super::{
    config::Gates,
    fingerprint::{Repo, Tree},
    freshness::{drift, Drift},
    identity::identify,
    input::{Dispatch, Event, Request, Role},
    ownership::{clash, Clash, Held, Mine},
    reader::{self, Board, BriefHash, Link, Subject},
    targets::{Placed, Unclear},
};
use crate::hub::types::*;
use rusqlite::Connection;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate {
    Issue,
    Spec,
    Freshness,
    Conflict,
}

/// 읽지 못한 것.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Hub,
    Git,
}

/// 막는 까닭. 안내 문구와 다음 명령은 `messages` 가 이 값만 보고 정한다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reason {
    NoIssue,
    /// `HUB-숫자` 가 아니다.
    BadIssue,
    UnknownIssue(IssueId),
    /// 이 일을 할 수 없는 상태다.
    Status(IssueId, IssueStatus),
    Ambiguous { candidates: Vec<IssueId> },
    /// `any` 는 이을 수 있는 명세가 있는가.
    SpecMissing { issue: IssueId, any: bool, brief: Option<BriefHash> },
    SpecBroken(IssueId),
    SpecStatus { issue: IssueId, spec: SpecId, status: SpecStatus, brief: Option<BriefHash> },
    Stale { issue: IssueId, spec: Option<SpecId>, drift: Drift, checkpoint_at: Option<String>, last_work_at: Option<String> },
    OpenConflict { id: ConflictId, source: SpecId },
    Owned { issue: Option<IssueId>, brief: Option<BriefHash>, clash: Clash },
    Unclear(Unclear),
    /// 위임할 이슈에 적은 범위가 없다.
    NoOwns { issue: IssueId, brief: Option<BriefHash> },
    Unreadable(Source),
    Timeout,
    Malformed,
}

impl Reason {
    /// 입력이나 읽기의 실패는 어느 게이트의 것도 아니다.
    pub(super) fn gate(&self) -> Option<Gate> {
        match self {
            Self::NoIssue | Self::BadIssue | Self::UnknownIssue(_) | Self::Status(..) | Self::Ambiguous { .. } => Some(Gate::Issue),
            Self::SpecMissing { .. } | Self::SpecBroken(_) | Self::SpecStatus { .. } => Some(Gate::Spec),
            Self::Stale { .. } | Self::Unclear(Unclear::CompoundCommit) => Some(Gate::Freshness),
            Self::OpenConflict { .. } | Self::Owned { .. } | Self::NoOwns { .. } | Self::Unclear(Unclear::Scope | Unclear::Syntax) => {
                Some(Gate::Conflict)
            }
            Self::Unclear(Unclear::ManyRoots) | Self::Unreadable(_) | Self::Timeout | Self::Malformed => None,
        }
    }
}

impl From<HubError> for Reason {
    fn from(error: HubError) -> Self {
        if matches!(error, HubError::Busy { .. }) { Self::Timeout } else { Self::Unreadable(Source::Hub) }
    }
}

/// 통과했을 때 어느 이슈와 명세였는지.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Passed {
    pub issue: Option<IssueId>,
    pub spec: Option<SpecId>,
}

#[must_use]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// 볼 것이 없었다. 아무것도 내보내지 않는다.
    Skipped,
    Allow(Passed),
    /// 다시 막으면 끝낼 수 없으므로 알리기만 한다. 완료 검사를 통과한 것은 아니다.
    Warn(Reason),
    Deny(Reason),
}

/// 작업본의 지문.
#[derive(Debug)]
pub(super) enum Basis {
    /// 이 호출에는 필요 없어 읽지 않았다.
    Unneeded,
    /// git 저장소가 아니거나 읽지 못했다.
    Unknown,
    Known(Tree),
}

impl Basis {
    pub(super) fn tree(&self) -> Option<&Tree> {
        match self {
            Self::Unneeded | Self::Unknown => None,
            Self::Known(tree) => Some(tree),
        }
    }
}

/// 대상이 확정된 호출 하나. 여기까지 온 값만 판정한다.
pub(super) struct Case<'a> {
    pub request: &'a Request,
    pub env_issue: Option<&'a str>,
    pub gates: Gates,
    /// 링크를 푼 프로젝트 루트.
    pub root: &'a Path,
    pub repo: Option<&'a Repo>,
    pub basis: &'a Basis,
    pub dispatch: Option<&'a Dispatch>,
    pub placed: &'a Placed,
}

impl Case<'_> {
    pub(super) fn ends_turn(&self) -> bool {
        match self.request.event {
            Event::PreToolUse => false,
            Event::Stop | Event::Complete => true,
        }
    }

    fn role(&self) -> Role {
        self.dispatch.map_or_else(|| self.request.role.unwrap_or_default(), Dispatch::role)
    }

    /// 커밋·인덱스 변경·완료는 호출에 적힌 경로 말고도 이미 고쳐 둔 파일을 모두 다룬다.
    fn sweeps(&self) -> bool {
        self.dispatch.is_none() && (self.placed.tree || self.placed.commits || self.ends_turn())
    }

    /// 지금 상태에서 이 일을 해도 되는가. 끝난 이슈는 증거도 같아야 하며 그것은 `fresh` 가 본다.
    fn permits(&self, status: IssueStatus) -> bool {
        let (reviews, releases) = match self.role() {
            Role::Implement => (false, false),
            Role::Review | Role::Qa => (true, false),
            Role::Verify | Role::Release => (true, true),
        };
        match status {
            IssueStatus::InProgress | IssueStatus::R1Fix => true,
            IssueStatus::R1Review => reviews || self.ends_turn(),
            IssueStatus::R2Pass => releases || self.ends_turn(),
            IssueStatus::Done => self.ends_turn(),
            IssueStatus::Todo | IssueStatus::Canceled => false,
        }
    }
}

/// 한 읽기 트랜잭션 안에서 판정한다. 바깥의 오류는 읽기 실패, 안쪽의 오류는 거절이다.
pub(super) fn judge(conn: &Connection, case: &Case<'_>) -> HubResult<Result<Passed, Reason>> {
    let board = reader::board(conn)?;
    let found = match identify(conn, case, &board)? {
        Ok(id) => reader::subject(conn, id)?.ok_or(Reason::UnknownIssue(id)),
        Err(reason) => Err(reason),
    };
    let subject = match found {
        Ok(subject) if case.gates.issue && !case.permits(subject.status) => return Ok(Err(Reason::Status(subject.id, subject.status))),
        Ok(subject) => Some(subject),
        Err(reason) if case.gates.issue => return Ok(Err(reason)),
        // 이슈 검사를 껐으면 명세와 최신화는 대상이 없다. 충돌과 경로는 그대로 본다.
        Err(_) => None,
    };
    if let Some(subject) = &subject {
        if let Err(reason) = spec(conn, case, subject)? {
            return Ok(Err(reason));
        }
        if let Err(reason) = fresh(conn, case, subject)? {
            return Ok(Err(reason));
        }
    }
    if case.gates.conflict {
        if let Some((id, source)) = reader::open_conflict(conn)? {
            return Ok(Err(Reason::OpenConflict { id, source }));
        }
        if let Err(reason) = ownership(case, subject.as_ref(), &board) {
            return Ok(Err(reason));
        }
    }
    Ok(Ok(Passed { issue: subject.as_ref().map(|s| s.id), spec: subject.as_ref().and_then(Subject::spec_id) }))
}

fn spec(conn: &Connection, case: &Case<'_>, subject: &Subject) -> HubResult<Result<(), Reason>> {
    if !case.gates.spec {
        return Ok(Ok(()));
    }
    let (issue, brief) = (subject.id, subject.brief.clone());
    Ok(match &subject.link {
        Link::None => Err(Reason::SpecMissing { issue, any: reader::has_specs(conn)?, brief }),
        Link::Broken => Err(Reason::SpecBroken(issue)),
        Link::Found(spec) => match spec.status {
            SpecStatus::Approved => Ok(()),
            status @ (SpecStatus::Draft | SpecStatus::Review | SpecStatus::Archived) => {
                Err(Reason::SpecStatus { issue, spec: spec.id, status, brief })
            }
        },
    })
}

fn fresh(conn: &Connection, case: &Case<'_>, subject: &Subject) -> HubResult<Result<(), Reason>> {
    if !case.gates.freshness {
        return Ok(Ok(()));
    }
    let Basis::Known(tree) = case.basis else { return Ok(Err(Reason::Unreadable(Source::Git))) };
    let Some(brief) = &subject.brief else { return Ok(Err(Reason::Unreadable(Source::Hub))) };
    let baseline = reader::baseline(conn, subject.id, &tree.print.worktree)?;
    let basis = reader::basis(conn, &subject.link)?;
    // 완료로 옮기면 지시의 해시가 바뀐다. 옮기기 직전의 지시가 체크포인트와 같았어야 완료 검사를 통과할 수 있던 그 작업이다.
    let before = if subject.status == IssueStatus::Done { reader::closed_from(conn, subject.id)? } else { None };
    let briefs: Vec<&BriefHash> = before.iter().chain([brief]).collect();
    Ok(match drift(baseline.as_ref(), basis.as_ref(), &briefs, tree) {
        None => Ok(()),
        Some(drift) => Err(Reason::Stale {
            issue: subject.id,
            spec: subject.spec_id(),
            drift,
            checkpoint_at: baseline.map(|found| found.at),
            last_work_at: reader::last_work(conn, subject.id)?,
        }),
    })
}

fn ownership(case: &Case<'_>, subject: Option<&Subject>, board: &Board) -> Result<(), Reason> {
    let me = subject.map(|s| s.id);
    let brief = || subject.and_then(|s| s.brief.clone());
    let mut mine: Vec<(&PathPattern, Mine)> = subject.iter().flat_map(|s| &s.owns).map(|path| (path, Mine::Declared)).collect();
    mine.extend(board.owns.iter().filter(|claim| Some(claim.issue_id) == me).map(|claim| (&claim.pattern, Mine::Declared)));
    if let (true, Some(issue), true) = (case.dispatch.is_some(), me, mine.is_empty()) {
        return Err(Reason::NoOwns { issue, brief: brief() });
    }
    if case.dispatch.is_none() {
        mine.extend(case.placed.paths.iter().map(|path| (path, Mine::Written)));
    }
    if case.sweeps() {
        let Basis::Known(tree) = case.basis else { return Err(Reason::Unreadable(Source::Git)) };
        mine.extend(tree.changed.iter().map(|path| (path, Mine::Written)));
    }
    let declared = board.open.iter().flat_map(|open| open.owns.iter().map(|path| (open.id, path, Held::Declared)));
    let claimed = board.owns.iter().map(|claim| (claim.issue_id, &claim.pattern, Held::Claimed));
    let others = declared.chain(claimed).filter(|(id, _, _)| Some(*id) != me);
    match clash(&mine, others, |dir| case.root.join(dir).is_dir()) {
        None => Ok(()),
        Some(clash) => Err(Reason::Owned { issue: me, brief: brief(), clash }),
    }
}
