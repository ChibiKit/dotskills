//! 허브의 값, 상태 전이, 소유권 경로, 오류. 데이터베이스에 접근하지 않는다.
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};
use std::fmt;
use std::str::FromStr;

pub type HubResult<T> = Result<T, HubError>;

#[must_use]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HubError {
    InvalidTransition { from: IssueStatus, to: IssueStatus },
    ProofRequired { issue_id: IssueId, to: IssueStatus, reason: &'static str },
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
    InvalidPath { path: String, reason: &'static str },
    NotFound { entity: &'static str, id: String },
    InvalidInput { message: String },
    Io { message: String },
    /// 다른 쓰기가 잠금을 놓지 않았다. 다시 시도하면 된다.
    Busy { message: String },
    Db { message: String },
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
            Self::InvalidInput { .. } => "invalid_input",
            Self::Io { .. } => "io_error",
            Self::Busy { .. } => "busy",
            Self::Db { .. } => "db_error",
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::InvalidInput { message: message.into() }
    }

    pub fn not_found(entity: &'static str, id: impl fmt::Display) -> Self {
        Self::NotFound { entity, id: id.to_string() }
    }

    /// API 와 `--json` 출력이 함께 쓰는 `error` 값.
    pub fn to_json(&self) -> Value {
        let mut value = json!({ "code": self.code(), "message": self.to_string() });
        if let Self::ClaimConflict(conflict) = self {
            value["conflict"] = json!(conflict);
        }
        if let Self::CycleDetected { path } = self {
            value["cycle"] = json!(path);
        }
        if let Self::OpenRuleConflict { conflict_ids, .. } = self {
            value["conflictIds"] = json!(conflict_ids);
        }
        if let Self::StaleBrief { current: brief_hash } | Self::BudgetTooSmall { brief_hash, .. } = self {
            value["brief_hash"] = json!(brief_hash);
        }
        if let Self::BudgetTooSmall { minimum_tokens, .. } = self {
            value["minimum_tokens"] = json!(minimum_tokens);
        }
        if let Self::VerifyFailed { report } = self {
            value["report"] = report.clone();
        }
        value
    }
}

fn join<T: fmt::Display>(items: &[T], separator: &str) -> String {
    items.iter().map(ToString::to_string).collect::<Vec<_>>().join(separator)
}

impl fmt::Display for HubError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTransition { from, to } => write!(f, "cannot move an issue from {from} to {to}"),
            Self::ProofRequired { issue_id, to, reason } => write!(f, "{issue_id} cannot move to {to}: {reason}"),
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
            Self::InvalidPath { path, reason } => write!(f, "invalid path {path:?}: {reason}"),
            Self::NotFound { entity, id } => write!(f, "{entity} {id} not found"),
            Self::InvalidInput { message } | Self::Io { message } | Self::Busy { message } | Self::Db { message } => {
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

/// `HUB-12` 꼴의 ID. 번호만 들고 있어 잘못된 ID 는 값으로 존재할 수 없다.
macro_rules! id_type {
    ($name:ident, $prefix:literal) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub struct $name(u32);

        impl $name {
            pub const PREFIX: &'static str = $prefix;

            pub(super) fn from_number(number: u32) -> Self {
                Self(number)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, concat!($prefix, "-{}"), self.0)
            }
        }

        impl FromStr for $name {
            type Err = HubError;
            fn from_str(text: &str) -> HubResult<Self> {
                text.strip_prefix(concat!($prefix, "-"))
                    .filter(|n| !n.starts_with(['0', '+']))
                    .and_then(|n| n.parse().ok())
                    .map(Self)
                    .ok_or_else(|| HubError::invalid(format!("{text:?} is not a {}-<number> id", $prefix)))
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                s.collect_str(self)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                String::deserialize(d)?.parse().map_err(serde::de::Error::custom)
            }
        }

        impl ToSql for $name {
            fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
                Ok(self.to_string().into())
            }
        }

        impl FromSql for $name {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                value.as_str()?.parse().map_err(|e: HubError| FromSqlError::Other(Box::new(e)))
            }
        }
    };
}

id_type!(SpecId, "SPEC");
id_type!(NodeId, "NODE");
id_type!(IssueId, "HUB");
id_type!(ArtifactId, "ART");
id_type!(ConflictId, "CONF");

/// 표의 CHECK 목록과 같은 글자로 저장되는 열거형.
macro_rules! text_enum {
    ($(#[$meta:meta])* $name:ident { $($(#[$vmeta:meta])* $variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $name { $($(#[$vmeta])* #[serde(rename = $text)] $variant),+ }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $text),+ }
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl FromStr for $name {
            type Err = HubError;
            fn from_str(text: &str) -> HubResult<Self> {
                Self::ALL.iter().copied().find(|v| v.as_str() == text).ok_or_else(|| {
                    HubError::invalid(format!(
                        "unknown {} {text:?}, expected one of: {}", stringify!($name), join(Self::ALL, ", ")
                    ))
                })
            }
        }

        impl ToSql for $name {
            fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
                Ok(self.as_str().into())
            }
        }

        impl FromSql for $name {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                value.as_str()?.parse().map_err(|e: HubError| FromSqlError::Other(Box::new(e)))
            }
        }
    };
}

text_enum!(SpecStatus { Draft = "draft", Review = "review", Approved = "approved", Archived = "archived" });
text_enum!(NodeKind {
    Goal = "Goal",
    Requirement = "Requirement",
    Invariant = "Invariant",
    AcceptanceCheck = "AcceptanceCheck",
    NonGoal = "NonGoal",
    Constraint = "Constraint",
    Decision = "Decision",
});
text_enum!(#[derive(Default)] NodePriority { P0 = "p0", P1 = "p1", #[default] Normal = "normal", Low = "low" });
text_enum!(#[derive(Default)] IssuePriority { P0 = "p0", #[default] P1 = "p1", P2 = "p2", P3 = "p3" });
text_enum!(IssueStatus {
    Todo = "Todo",
    InProgress = "InProgress",
    R1Review = "R1Review",
    R1Fix = "R1Fix",
    R2Pass = "R2Pass",
    Done = "Done",
    Canceled = "Canceled",
});
text_enum!(#[derive(Default)] ClaimMode { #[default] Own = "own", Read = "read" });
text_enum!(StampStage {
    R1Pass = "R1Pass",
    R1Fail = "R1Fail",
    R2Pass = "R2Pass",
    R2Fail = "R2Fail",
    DoneProof = "DoneProof",
});
text_enum!(StampVerdict { Pass = "pass", Fail = "fail" });
text_enum!(ConflictKind { Similar = "similar", RuleConflict = "rule_conflict", SupersedeNeeded = "supersede_needed" });
text_enum!(ConflictStatus { Open = "open", Resolved = "resolved" });
text_enum!(ResolutionAction { Supersede = "supersede", KeepExisting = "keep-existing", Amend = "amend" });
text_enum!(
    /// 올릴 수 있는 산출물 형식.
    ArtifactMime {
        Html = "text/html",
        Png = "image/png",
        Jpeg = "image/jpeg",
        Webp = "image/webp",
        Svg = "image/svg+xml",
        Json = "application/json",
        Text = "text/plain",
        Markdown = "text/markdown",
    }
);

impl ArtifactMime {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Html => "html",
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
            Self::Svg => "svg",
            Self::Json => "json",
            Self::Text => "txt",
            Self::Markdown => "md",
        }
    }
}

impl From<NodePriority> for IssuePriority {
    fn from(priority: NodePriority) -> Self {
        match priority {
            NodePriority::P0 => Self::P0,
            NodePriority::P1 => Self::P1,
            NodePriority::Normal => Self::P2,
            NodePriority::Low => Self::P3,
        }
    }
}

/// 규칙이 허락한 상태 이동. `IssueStatus::transition` 만 만들 수 있다.
#[must_use]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Transition {
    from: IssueStatus,
    to: IssueStatus,
}

/// 필요한 증거까지 확인한 상태 이동. 저장소는 이 값으로만 상태를 쓴다.
#[must_use]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthorizedTransition(Transition);

impl IssueStatus {
    pub fn allowed_next(self) -> &'static [Self] {
        match self {
            Self::Todo => &[Self::InProgress, Self::Canceled],
            Self::InProgress => &[Self::R1Review, Self::Canceled, Self::Todo],
            Self::R1Review => &[Self::R1Fix, Self::R2Pass, Self::Canceled],
            Self::R1Fix => &[Self::R1Review, Self::R2Pass, Self::Canceled],
            Self::R2Pass => &[Self::Done, Self::R1Fix],
            Self::Done => &[],
            Self::Canceled => &[Self::Todo],
        }
    }

    pub fn transition(self, to: Self) -> HubResult<Transition> {
        if self.allowed_next().contains(&to) {
            Ok(Transition { from: self, to })
        } else {
            Err(HubError::InvalidTransition { from: self, to })
        }
    }

    /// 끝났거나 취소되어 파일을 더 잡을 이유가 없는 상태.
    pub fn is_closed(self) -> bool {
        match self {
            Self::Done | Self::Canceled => true,
            Self::Todo | Self::InProgress | Self::R1Review | Self::R1Fix | Self::R2Pass => false,
        }
    }
}

impl Transition {
    pub fn authorize(self, issue_id: IssueId, stamps: &[Stamp]) -> HubResult<AuthorizedTransition> {
        let (proven, reason) = match self.to {
            IssueStatus::R2Pass => (
                stamps.iter().any(Stamp::proves_r2),
                "needs an R2Pass stamp with verdict pass, commit_sha, test_cmd and a reviewer_model other than author_model",
            ),
            IssueStatus::Done => (
                stamps.iter().any(|s| s.proves_r2() || s.proves_done()),
                "needs a valid R2Pass stamp, or a DoneProof stamp with verdict pass, commit_sha and test_cmd",
            ),
            IssueStatus::Todo
            | IssueStatus::InProgress
            | IssueStatus::R1Review
            | IssueStatus::R1Fix
            | IssueStatus::Canceled => (true, ""),
        };
        if proven {
            Ok(AuthorizedTransition(self))
        } else {
            Err(HubError::ProofRequired { issue_id, to: self.to, reason })
        }
    }
}

impl AuthorizedTransition {
    pub fn from(self) -> IssueStatus {
        self.0.from
    }

    pub fn to(self) -> IssueStatus {
        self.0.to
    }
}

/// 저장소 안을 가리키는 정규화된 경로 또는 글롭. `파일::심볼` 로 심볼 하나만 가리킬 수 있다.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct PathPattern(String);

impl PathPattern {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// 두 패턴이 같은 파일을 가리킬 수 있으면 참. 디렉터리는 그 아래 전부를 뜻한다.
    /// 대소문자를 가리지 않는 파일 시스템이 있으므로 소문자로 견준다.
    pub fn overlaps(&self, other: &Self) -> bool {
        let (a, b) = (self.0.to_lowercase(), other.0.to_lowercase());
        let ((path_a, symbol_a), (path_b, symbol_b)) = (split_symbol(&a), split_symbol(&b));
        if let (Some(x), Some(y)) = (symbol_a, symbol_b) {
            if x != y {
                return false;
            }
        }
        let a: Vec<&str> = path_a.split('/').collect();
        let b: Vec<&str> = path_b.split('/').collect();
        paths_overlap(&a, &b)
    }
}

impl fmt::Display for PathPattern {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for PathPattern {
    type Err = HubError;
    fn from_str(text: &str) -> HubResult<Self> {
        let fail = |reason| Err(HubError::InvalidPath { path: text.to_owned(), reason });
        let slashed = text.trim().replace('\\', "/");
        let bytes = slashed.as_bytes();
        if slashed.chars().any(char::is_control) {
            return fail("control characters are not allowed");
        }
        let drive =
            bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes.get(2) != Some(&b':');
        if slashed.starts_with('/') || drive {
            return fail("must be relative to the repository root");
        }
        let (path, symbol) = split_symbol(&slashed);
        let mut parts = Vec::new();
        for part in path.split('/') {
            match part {
                "" | "." => {}
                ".." => return fail("'..' is not allowed"),
                part if part.matches('{').count() != part.matches('}').count() => {
                    return fail("braces must open and close within one path segment")
                }
                part => parts.push(part),
            }
        }
        if parts.is_empty() {
            return fail("is empty; use '**' for the whole repository");
        }
        let path = parts.join("/");
        match symbol {
            Some("") => fail("symbol is empty"),
            Some(symbol) => Ok(Self(format!("{path}::{symbol}"))),
            None => Ok(Self(path)),
        }
    }
}

impl<'de> Deserialize<'de> for PathPattern {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d)?.parse().map_err(serde::de::Error::custom)
    }
}

impl FromSql for PathPattern {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        value.as_str()?.parse().map_err(|e: HubError| FromSqlError::Other(Box::new(e)))
    }
}

fn split_symbol(text: &str) -> (&str, Option<&str>) {
    text.split_once("::").map_or((text, None), |(path, symbol)| (path, Some(symbol)))
}

/// `ok[i][j]` 는 a[i..] 와 b[j..] 가 겹치는지. 표로 풀어 `**` 가 많아도 시간이 폭발하지 않는다.
fn paths_overlap(a: &[&str], b: &[&str]) -> bool {
    // 한쪽이 먼저 끝나면 그쪽이 다른 쪽을 품은 디렉터리다.
    let mut ok = vec![vec![true; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            let skip_a = || ok[i][j + 1] && !is_last_file(&b[j..]);
            let skip_b = || ok[i + 1][j] && !is_last_file(&a[i..]);
            ok[i][j] = match (a[i] == "**", b[j] == "**") {
                (true, true) => ok[i + 1][j] || ok[i][j + 1],
                (true, false) => ok[i + 1][j] || skip_a(),
                (false, true) => ok[i][j + 1] || skip_b(),
                (false, false) => ok[i + 1][j + 1] && segments_overlap(a[i], b[j]),
            };
        }
    }
    ok[0][0]
}

/// shortcut: 마지막 조각에 `.md` 같은 확장자가 있으면 파일로 보아 `**/*.rs` 와 `README.md` 를 겹치지 않게 한다.
/// 확장자처럼 보이는 디렉터리를 글롭과 견줘야 하면 실제 파일 목록으로 판정하도록 바꾼다.
fn is_last_file(rest: &[&str]) -> bool {
    let [last] = rest else { return false };
    last.rsplit_once('.').is_some_and(|(stem, ext)| {
        !stem.is_empty()
            && ext.starts_with(|c: char| c.is_ascii_alphabetic())
            && ext.chars().all(|c| c.is_ascii_alphanumeric())
    })
}

#[derive(Clone, Copy)]
enum Glob {
    Star,
    Any,
    Char(char),
}

/// `[..]` 는 한 글자, `{..}` 는 아무 글자열로 넓게 읽는다. 겹침을 놓치는 것보다 한 번 더 막는 쪽이 안전하다.
fn glob_tokens(segment: &str) -> Vec<Glob> {
    let mut tokens = Vec::new();
    let mut rest = segment;
    while let Some(c) = rest.chars().next() {
        let (token, used) = match c {
            '*' => (Glob::Star, 1),
            '?' => (Glob::Any, 1),
            '[' => rest.find(']').map_or((Glob::Char(c), 1), |end| (Glob::Any, end + 1)),
            '{' => rest.rfind('}').map_or((Glob::Char(c), 1), |end| (Glob::Star, end + 1)),
            c => (Glob::Char(c), c.len_utf8()),
        };
        tokens.push(token);
        rest = &rest[used..];
    }
    tokens
}

fn segments_overlap(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let (a, b) = (glob_tokens(a), glob_tokens(b));
    let mut ok = vec![vec![false; b.len() + 1]; a.len() + 1];
    for i in (0..=a.len()).rev() {
        for j in (0..=b.len()).rev() {
            ok[i][j] = match (a.get(i), b.get(j)) {
                (None, None) => true,
                (Some(Glob::Star), y) => ok[i + 1][j] || (y.is_some() && ok[i][j + 1]),
                (x, Some(Glob::Star)) => ok[i][j + 1] || (x.is_some() && ok[i + 1][j]),
                (Some(Glob::Char(x)), Some(Glob::Char(y))) => x == y && ok[i + 1][j + 1],
                (Some(Glob::Any), Some(Glob::Any | Glob::Char(_))) | (Some(Glob::Char(_)), Some(Glob::Any)) => {
                    ok[i + 1][j + 1]
                }
                (None, Some(Glob::Any | Glob::Char(_))) | (Some(Glob::Any | Glob::Char(_)), None) => false,
            };
        }
    }
    ok[0][0]
}

/// API 로 나가는 이름이 camelCase 인 도메인 모델.
macro_rules! model {
    ($($(#[$meta:meta])* $name:ident { $($(#[$fmeta:meta])* $field:ident: $ty:ty),+ $(,)? })+) => {$(
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name { $($(#[$fmeta])* pub $field: $ty),+ }
    )+};
}

model! {
    Spec {
        id: SpecId,
        title: String,
        north_star: String,
        status: SpecStatus,
        version: i64,
        created_by: String,
        created_at: String,
        updated_at: String,
    }
    SpecRevision {
        id: i64,
        spec_id: SpecId,
        version: i64,
        /// `{ "spec": .., "nodes": [..] }`
        snapshot: Value,
        author: String,
        note: String,
        created_at: String,
    }
    Node {
        id: NodeId,
        spec_id: Option<SpecId>,
        issue_id: Option<IssueId>,
        kind: NodeKind,
        title: String,
        body: String,
        priority: NodePriority,
        checked: bool,
        immutable: bool,
        superseded: bool,
        /// 이 규칙을 대체한 명세나 노드의 ID.
        superseded_by: Option<String>,
        position: i64,
        created_by: String,
        created_at: String,
        updated_at: String,
    }
    Issue {
        id: IssueId,
        spec_id: Option<SpecId>,
        parent_id: Option<IssueId>,
        external_ref: Option<String>,
        title: String,
        goal: String,
        status: IssueStatus,
        priority: IssuePriority,
        assignee: String,
        owns: Vec<PathPattern>,
        reads: Vec<PathPattern>,
        needs: Vec<IssueId>,
        fails: Vec<String>,
        verify_cmd: String,
        created_at: String,
        updated_at: String,
    }
    Claim {
        id: i64,
        issue_id: IssueId,
        agent: String,
        pattern: PathPattern,
        mode: ClaimMode,
        active: bool,
        claimed_at: String,
        released_at: Option<String>,
    }
    Stamp {
        id: i64,
        issue_id: IssueId,
        stage: StampStage,
        commit_sha: String,
        test_cmd: String,
        test_summary: String,
        reviewer_model: String,
        author_model: String,
        artifact_sha256: String,
        verdict: StampVerdict,
        notes: String,
        created_at: String,
    }
    Event {
        seq: i64,
        issue_id: Option<IssueId>,
        spec_id: Option<SpecId>,
        agent: String,
        kind: String,
        summary: String,
        payload: Value,
        created_at: String,
    }
    Artifact {
        id: ArtifactId,
        issue_id: Option<IssueId>,
        spec_id: Option<SpecId>,
        title: String,
        mime_type: ArtifactMime,
        /// 데이터베이스 파일이 있는 폴더 기준 경로.
        rel_path: String,
        sha256: String,
        size_bytes: i64,
        created_by: String,
        created_at: String,
    }
    /// 새 명세와 기존 명세·규칙 사이의 충돌. 풀지 않은 `rule_conflict` 는 승인을 막는다.
    Conflict {
        id: ConflictId,
        source_spec_id: SpecId,
        source_node_id: Option<NodeId>,
        target_spec_id: Option<SpecId>,
        target_node_id: Option<NodeId>,
        kind: ConflictKind,
        summary: String,
        score: f64,
        status: ConflictStatus,
        /// 아직 풀지 않았으면 빈 글자로 나간다.
        #[serde(with = "blank_when_none")]
        resolution_action: Option<ResolutionAction>,
        resolution_note: String,
        created_at: String,
        resolved_at: Option<String>,
    }
}

mod blank_when_none {
    use super::*;

    pub fn serialize<S: Serializer>(action: &Option<ResolutionAction>, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(action.map_or("", ResolutionAction::as_str))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<ResolutionAction>, D::Error> {
        let text = String::deserialize(d)?;
        (!text.is_empty()).then(|| text.parse().map_err(serde::de::Error::custom)).transpose()
    }
}

/// 계약이 정한 이름 그대로 내보내므로 다른 값과 달리 snake_case 다.
#[must_use]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaimConflict {
    pub requested_pattern: PathPattern,
    pub conflicting_issue_id: IssueId,
    pub conflicting_agent: String,
    pub conflicting_pattern: PathPattern,
}

impl Node {
    pub fn ensure_mutable(&self) -> HubResult<()> {
        if self.immutable {
            return Err(HubError::ImmutableNode { id: self.id });
        }
        Ok(())
    }
}

impl Stamp {
    fn has_evidence(&self, stage: StampStage) -> bool {
        self.stage == stage
            && self.verdict == StampVerdict::Pass
            && !self.commit_sha.trim().is_empty()
            && !self.test_cmd.trim().is_empty()
    }

    /// 작성자와 다른 모델이 검수한 R2 통과 증거인가. 작성 모델이 비어 있으면 견주지 않는다.
    #[must_use]
    pub fn proves_r2(&self) -> bool {
        let (reviewer, author) = (self.reviewer_model.trim(), self.author_model.trim());
        self.has_evidence(StampStage::R2Pass) && !reviewer.is_empty() && !reviewer.eq_ignore_ascii_case(author)
    }

    #[must_use]
    pub fn proves_done(&self) -> bool {
        self.has_evidence(StampStage::DoneProof)
    }
}
