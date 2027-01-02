//! 허브의 오류. 명령줄과 API 는 같은 JSON 을 낸다. 화면은 `code`·`reason` 과 값으로 글을 만들고 `message` 는 모르는 오류에만 쓴다.
use super::types::*;
use serde_json::{json, Value};
use std::fmt;

pub type HubResult<T> = Result<T, HubError>;

#[must_use]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HubError {
    InvalidTransition { from: IssueStatus, to: IssueStatus },
    ProofRequired { issue_id: IssueId, to: IssueStatus, missing: MissingProof },
    ClaimConflict(Box<ClaimConflict>),
    /// 처음과 끝이 같은 이슈인 경로.
    CycleDetected { path: Vec<IssueId> },
    ImmutableNode { id: NodeId },
    OpenRuleConflict { spec_id: SpecId, conflict_ids: Vec<ConflictId> },
    /// 이미 닫힌 충돌은 판단을 덮어쓰지 않는다.
    AlreadyResolved { id: ConflictId },
    /// 고쳐 쓴 글도 같은 규칙과 어긋난다.
    StillContradicts { id: ConflictId, rule: NodeId },
    /// 읽은 뒤에 이슈의 지시가 바뀌었다. `current` 는 지금의 `brief_hash`.
    StaleBrief { current: String },
    /// 엄격한 예산이 꼭 남겨야 하는 내용보다 작다.
    BudgetTooSmall { minimum_tokens: usize, brief_hash: String },
    /// 옮겨 온 내용이 원본과 다르다. `report` 는 개수와 다른 항목.
    VerifyFailed { report: Value },
    InvalidPath { path: String, problem: PathProblem },
    NotFound { entity: &'static str, id: String },
    InvalidInput(InputProblem),
    Io { message: String },
    /// 다른 쓰기가 잠금을 놓지 않았다. 다시 시도하면 된다.
    Busy { message: String },
    Db { message: String },
}

/// 상태를 옮기는 데 모자란 증거.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MissingProof {
    R2Pass,
    Done,
}

/// 쓸 수 없는 경로의 까닭.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathProblem {
    ControlCharacter,
    Absolute,
    ParentFolder,
    SplitBraces,
    Empty,
    EmptySymbol,
    NotRegularFile,
    FolderMoved,
}

/// 받아들일 수 없는 입력의 까닭. 화면에서 만날 수 있는 것은 저마다 이름이 있고 나머지는 `Other` 다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputProblem {
    EmptyField { field: &'static str },
    IssueDone { id: IssueId },
    IssueClosed { id: IssueId, status: IssueStatus },
    NoRuleToSupersede { id: ConflictId },
    NorthStarChanged { id: ConflictId },
    BadArtifactHash,
    BadCommit,
    /// 허브가 든 Git 저장소에 없거나 커밋이 아니다.
    UnknownCommit { commit: String },
    ArtifactTooLarge { max_bytes: usize },
    Other(String),
}

impl MissingProof {
    fn reason(self) -> &'static str {
        match self {
            Self::R2Pass => "needs_r2_pass",
            Self::Done => "needs_done_proof",
        }
    }
}

impl fmt::Display for MissingProof {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::R2Pass => "needs an R2Pass stamp with verdict pass, commit_sha, test_cmd and a reviewer_model other than author_model, recorded for the current brief and commit with no failed check after it",
            Self::Done => "needs a valid R2Pass stamp, or a DoneProof stamp with verdict pass, commit_sha and test_cmd, recorded for the current brief and commit; a failed review needs a new R2Pass",
        })
    }
}

impl PathProblem {
    fn reason(self) -> &'static str {
        match self {
            Self::ControlCharacter => "path_control_character",
            Self::Absolute => "path_absolute",
            Self::ParentFolder => "path_parent_folder",
            Self::SplitBraces => "path_split_braces",
            Self::Empty => "path_empty",
            Self::EmptySymbol => "path_empty_symbol",
            Self::NotRegularFile => "path_not_regular_file",
            Self::FolderMoved => "path_folder_moved",
        }
    }
}

impl fmt::Display for PathProblem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::ControlCharacter => "control characters are not allowed",
            Self::Absolute => "must be relative to the repository root",
            Self::ParentFolder => "'..' is not allowed",
            Self::SplitBraces => "braces must open and close within one path segment",
            Self::Empty => "is empty; use '**' for the whole repository",
            Self::EmptySymbol => "symbol is empty",
            Self::NotRegularFile => "not a regular file",
            Self::FolderMoved => "the artifact folder points somewhere else",
        })
    }
}

impl InputProblem {
    /// 이름과, 글에 끼울 값. 이름이 없으면 `message` 뿐이다.
    fn details(&self) -> Option<(&'static str, Value)> {
        Some(match self {
            Self::EmptyField { field } => ("empty_field", json!({ "field": field })),
            Self::IssueDone { id } => ("issue_done", json!({ "issueId": id })),
            Self::IssueClosed { id, status } => ("issue_closed", json!({ "issueId": id, "status": status })),
            Self::NoRuleToSupersede { id } => ("no_rule_to_supersede", json!({ "conflictId": id })),
            Self::NorthStarChanged { id } => ("north_star_changed", json!({ "conflictId": id })),
            Self::BadArtifactHash => ("bad_artifact_hash", json!({})),
            Self::BadCommit => ("bad_commit", json!({ "min": CommitId::MIN, "max": CommitId::MAX })),
            Self::UnknownCommit { commit } => ("unknown_commit", json!({ "commit": commit })),
            Self::ArtifactTooLarge { max_bytes } => ("artifact_too_large", json!({ "maxBytes": max_bytes })),
            Self::Other(_) => return None,
        })
    }
}

impl fmt::Display for InputProblem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyField { field } => write!(f, "{field} must not be empty"),
            Self::IssueDone { id } => write!(f, "{id} is Done and cannot be edited"),
            Self::IssueClosed { id, status } => write!(f, "{id} is {status} and cannot claim paths"),
            Self::NoRuleToSupersede { id } => write!(f, "{id} has no target node to supersede; use keep-existing or amend"),
            Self::NorthStarChanged { id } => {
                write!(f, "the North Star no longer causes {id}; resolve it with keep-existing or pass the current northStar")
            }
            Self::BadArtifactHash => f.write_str("artifactSha256 must be 64 hex digits"),
            Self::BadCommit => write!(f, "the commit must be a Git SHA of {} to {} hex digits that are not all zeros", CommitId::MIN, CommitId::MAX),
            Self::UnknownCommit { commit } => write!(f, "{commit} is not one commit in this Git repository"),
            Self::ArtifactTooLarge { max_bytes } => write!(f, "an artifact must not exceed {max_bytes} bytes"),
            Self::Other(message) => f.write_str(message),
        }
    }
}

impl From<InputProblem> for HubError {
    fn from(problem: InputProblem) -> Self {
        Self::InvalidInput(problem)
    }
}

impl HubError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidTransition { .. } => "invalid_transition",
            Self::ProofRequired { .. } => "proof_required",
            Self::ClaimConflict(_) => "claim_conflict",
            Self::CycleDetected { .. } => "cycle_detected",
            Self::ImmutableNode { .. } => "immutable_node",
            Self::OpenRuleConflict { .. } => "open_rule_conflict",
            Self::AlreadyResolved { .. } => "already_resolved",
            Self::StillContradicts { .. } => "still_contradicts",
            Self::StaleBrief { .. } => "STALE_BRIEF",
            Self::BudgetTooSmall { .. } => "budget_too_small",
            Self::VerifyFailed { .. } => "verify_failed",
            Self::InvalidPath { .. } => "invalid_path",
            Self::NotFound { .. } => "not_found",
            Self::InvalidInput(_) => "invalid_input",
            Self::Io { .. } => "io_error",
            Self::Busy { .. } => "busy",
            Self::Db { .. } => "db_error",
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        InputProblem::Other(message.into()).into()
    }

    pub fn not_found(entity: &'static str, id: impl fmt::Display) -> Self {
        Self::NotFound { entity, id: id.to_string() }
    }

    /// `code` 와 `message` 말고 오류마다 다른 값.
    fn details(&self) -> Value {
        match self {
            Self::InvalidTransition { from, to } => json!({ "from": from, "to": to }),
            Self::ProofRequired { issue_id, to, missing } => json!({ "issueId": issue_id, "to": to, "reason": missing.reason() }),
            Self::ClaimConflict(conflict) => json!({ "conflict": conflict }),
            Self::CycleDetected { path } => json!({ "cycle": path }),
            Self::ImmutableNode { id } => json!({ "nodeId": id }),
            Self::OpenRuleConflict { spec_id, conflict_ids } => json!({ "specId": spec_id, "conflictIds": conflict_ids }),
            Self::AlreadyResolved { id } => json!({ "conflictId": id }),
            Self::StillContradicts { id, rule } => json!({ "conflictId": id, "nodeId": rule }),
            Self::StaleBrief { current } => json!({ "brief_hash": current }),
            Self::BudgetTooSmall { minimum_tokens, brief_hash } => {
                json!({ "minimum_tokens": minimum_tokens, "brief_hash": brief_hash })
            }
            Self::VerifyFailed { report } => json!({ "report": report }),
            Self::InvalidPath { path, problem } => json!({ "path": path, "reason": problem.reason() }),
            Self::NotFound { entity, id } => json!({ "entity": entity, "id": id }),
            Self::InvalidInput(problem) => match problem.details() {
                Some((reason, mut values)) => {
                    values["reason"] = json!(reason);
                    values
                }
                None => json!({}),
            },
            Self::Io { .. } | Self::Busy { .. } | Self::Db { .. } => json!({}),
        }
    }

    /// API 와 `--json` 출력이 함께 쓰는 `error` 값.
    pub fn to_json(&self) -> Value {
        let mut value = self.details();
        value["code"] = json!(self.code());
        value["message"] = json!(self.to_string());
        value
    }
}

impl fmt::Display for HubError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTransition { from, to } => write!(f, "cannot move an issue from {from} to {to}"),
            Self::ProofRequired { issue_id, to, missing } => write!(f, "{issue_id} cannot move to {to}: {missing}"),
            Self::ClaimConflict(c) => write!(
                f,
                "{} overlaps {} owned by {} for {}",
                c.requested_pattern, c.conflicting_pattern, c.conflicting_agent, c.conflicting_issue_id
            ),
            Self::CycleDetected { path } => write!(f, "dependency cycle: {}", join(path, " -> ")),
            Self::ImmutableNode { id } => write!(f, "{id} is immutable"),
            Self::OpenRuleConflict { spec_id, conflict_ids } => {
                write!(f, "{spec_id} cannot be approved until these conflicts are resolved: {}", join(conflict_ids, ", "))
            }
            Self::AlreadyResolved { id } => write!(f, "{id} is already resolved"),
            Self::StillContradicts { id, rule } => {
                write!(f, "the amended text still contradicts {rule}, so {id} stays open and nothing was saved")
            }
            Self::StaleBrief { .. } => f.write_str("the brief changed; read it again before continuing"),
            Self::BudgetTooSmall { minimum_tokens, .. } => {
                write!(f, "the goal, rules and latest checkpoint need a budget of at least {minimum_tokens} tokens")
            }
            Self::VerifyFailed { .. } => f.write_str("imported content differs from the export; nothing was saved"),
            Self::InvalidPath { path, problem } => write!(f, "invalid path {path:?}: {problem}"),
            Self::NotFound { entity, id } => write!(f, "{entity} {id} not found"),
            Self::InvalidInput(problem) => write!(f, "{problem}"),
            Self::Io { message } | Self::Busy { message } | Self::Db { message } => {
                f.write_str(message)
            }
        }
    }
}

impl std::error::Error for HubError {}

impl From<rusqlite::Error> for HubError {
    fn from(e: rusqlite::Error) -> Self {
        let message = e.to_string();
        match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => Self::Busy { message },
            Some(_) | None => Self::Db { message },
        }
    }
}

impl From<std::io::Error> for HubError {
    fn from(e: std::io::Error) -> Self {
        Self::Io { message: e.to_string() }
    }
}
