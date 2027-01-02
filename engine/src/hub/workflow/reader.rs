//! 허브 데이터베이스를 읽기만 하는 길. `HubStore::open` 은 WAL 전환과 표 만들기를 하고 15초까지 기다리므로 훅에서 쓰지 않는다.
use super::{
    fingerprint::Sha,
    freshness::{Baseline, SpecBasis, SyncV1},
};
use crate::hub::{
    brief,
    schema::SCHEMA_VERSION,
    sql::{all, claims, from_text, issue, spec},
    types::*,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::{path::Path, str::FromStr};

/// 이보다 오래 잠겨 있으면 기다리지 않고 알린다.
const BUSY_MS: u32 = 50;

/// 이슈의 지시(`brief`) 해시.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BriefHash(String);

impl BriefHash {
    pub(super) fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for BriefHash {
    type Err = HubError;
    fn from_str(text: &str) -> HubResult<Self> {
        if brief::is_hash(text) { Ok(Self(text.to_owned())) } else { Err(HubError::invalid("a brief hash is 64 lowercase hex digits")) }
    }
}

/// 한 시점의 내용만 보도록 `work` 전체를 읽기 트랜잭션 하나로 묶는다.
pub(super) fn read<T>(db: &Path, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
    let mut conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.execute_batch(&format!("PRAGMA query_only=ON; PRAGMA busy_timeout={BUSY_MS};"))?;
    let tx = conn.transaction()?;
    let version: String = tx.query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |r| r.get(0))?;
    if version != SCHEMA_VERSION {
        return Err(HubError::Db { message: format!("unsupported hub schema_version {version:?}") });
    }
    work(&tx)
}

/// 진행 중인 이슈 하나.
#[derive(Debug, Clone)]
pub(super) struct Open {
    pub id: IssueId,
    pub assignee: String,
    pub owns: Vec<PathPattern>,
}

/// 어느 이슈인지 고르고 겹침을 보는 데 쓰는, 프로젝트 전체의 모습.
#[derive(Debug)]
pub(super) struct Board {
    pub open: Vec<Open>,
    /// 놓지 않은 `own` 예약.
    pub owns: Vec<Claim>,
}

pub(super) fn board(conn: &Connection) -> HubResult<Board> {
    let sql = "SELECT id,assignee,owns_json FROM issues WHERE status=?1 ORDER BY rowid";
    let open = all(conn, sql, [IssueStatus::InProgress], |r| Ok(Open { id: r.get(0)?, assignee: r.get(1)?, owns: from_text(r, "owns_json")? }))?;
    let mut owns = claims(conn, None, true)?;
    owns.retain(|claim| claim.mode == ClaimMode::Own);
    Ok(Board { open, owns })
}

/// 이슈가 가리키는 명세.
#[derive(Debug)]
pub(super) enum Link {
    None,
    /// ID 가 잘못되었거나 그 명세가 없다.
    Broken,
    Found(Box<Spec>),
}

#[derive(Debug)]
pub(super) struct Subject {
    pub id: IssueId,
    pub status: IssueStatus,
    pub owns: Vec<PathPattern>,
    pub link: Link,
    /// 명세 연결이 깨졌으면 계산할 수 없다.
    pub brief: Option<BriefHash>,
}

impl Subject {
    pub(super) fn spec_id(&self) -> Option<SpecId> {
        match &self.link {
            Link::None | Link::Broken => None,
            Link::Found(spec) => Some(spec.id),
        }
    }
}

/// 없는 이슈면 `None`.
pub(super) fn subject(conn: &Connection, id: IssueId) -> HubResult<Option<Subject>> {
    let sql = "SELECT status,owns_json,spec_id FROM issues WHERE id=?1";
    let row = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, from_text(r, "owns_json")?, r.get::<_, Option<String>>(2)?));
    let Some((status, owns, linked)) = conn.query_row(sql, [id], row).optional()? else { return Ok(None) };
    let link = match linked.as_deref().map(str::parse::<SpecId>) {
        None => Link::None,
        Some(Err(_)) => Link::Broken,
        Some(Ok(id)) => match spec(conn, id) {
            Ok(spec) => Link::Found(Box::new(spec)),
            Err(HubError::NotFound { .. }) => Link::Broken,
            Err(error) => return Err(error),
        },
    };
    let brief = match link {
        Link::Broken => None,
        Link::None | Link::Found(_) => Some(BriefHash(brief::current_hash(conn, &issue(conn, id)?)?)),
    };
    Ok(Some(Subject { id, status, owns, link, brief }))
}

pub(super) fn basis(conn: &Connection, link: &Link) -> HubResult<Option<SpecBasis>> {
    match link {
        Link::None | Link::Broken => Ok(None),
        Link::Found(spec) => SpecBasis::of(conn, spec).map(Some),
    }
}

/// 손으로 남긴 메모와 `syncV1` 이 없는 옛 기록은 건너뛴다.
pub(super) fn baseline(conn: &Connection, id: IssueId, worktree: &Sha) -> HubResult<Option<Baseline>> {
    let sql = "SELECT created_at, json_extract(payload_json,'$.syncV1'), json_extract(payload_json,'$.briefHash') FROM events
        WHERE issue_id=?1 AND kind='checkpoint'
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.syncV1.worktree') END = ?2
        ORDER BY seq DESC LIMIT 1";
    let row = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?));
    let Some((at, sync, brief)) = conn.query_row(sql, params![id, worktree.as_str()], row).optional()? else { return Ok(None) };
    // 모양이 다른 기록은 증거가 아니다. 이 판보다 새 엔진이 남겼을 수 있다.
    let parsed = (serde_json::from_str::<SyncV1>(&sync).ok(), brief.and_then(|text| text.parse().ok()));
    Ok(match parsed {
        (Some(sync), Some(brief)) => Some(Baseline { sync, brief, at }),
        (None | Some(_), None) | (None, Some(_)) => None,
    })
}

/// 마지막으로 `Done` 이 되기 직전의 지시. 이 기록이 없는 옛 이벤트와 가져온 이슈는 `None` 이고, 그때는 새 체크포인트가 있어야 한다.
pub(super) fn closed_from(conn: &Connection, id: IssueId) -> HubResult<Option<BriefHash>> {
    let sql = "SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.briefHash') END FROM events
        WHERE issue_id=?1 AND kind='issue.status' ORDER BY seq DESC LIMIT 1";
    let found = conn.query_row(sql, [id], |r| r.get::<_, Option<String>>(0)).optional()?.flatten();
    Ok(found.and_then(|text| text.parse().ok()))
}

/// 이 이슈에서 마지막으로 무언가 한 시각.
pub(super) fn last_work(conn: &Connection, id: IssueId) -> HubResult<Option<String>> {
    let sql = "SELECT created_at FROM events WHERE issue_id=?1 ORDER BY seq DESC LIMIT 1";
    Ok(conn.query_row(sql, [id], |r| r.get(0)).optional()?)
}

/// 이 이름으로 마지막 체크포인트를 남긴 이슈. 끝난 이슈는 `closed` 일 때만 준다.
pub(super) fn checkpointed_by(conn: &Connection, agent: &str, closed: bool) -> HubResult<Option<IssueId>> {
    let sql = "SELECT i.id FROM events e JOIN issues i ON i.id=e.issue_id WHERE e.kind='checkpoint' AND e.agent=?1
        AND (?2 OR i.status NOT IN ('Done','Canceled')) ORDER BY e.seq DESC LIMIT 1";
    Ok(conn.query_row(sql, params![agent, closed], |r| r.get(0)).optional()?)
}

/// 이 작업 트리에서 마지막으로 체크포인트를 남긴, `assignee` 가 맡은 이슈.
pub(super) fn checkpointed_in(conn: &Connection, worktree: &Sha, assignee: &str) -> HubResult<Option<IssueId>> {
    let sql = "SELECT i.id FROM events e JOIN issues i ON i.id=e.issue_id WHERE e.kind='checkpoint' AND i.assignee=?2
        AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json,'$.syncV1.worktree') END = ?1
        ORDER BY e.seq DESC LIMIT 1";
    Ok(conn.query_row(sql, [worktree.as_str(), assignee], |r| r.get(0)).optional()?)
}

pub(super) fn open_conflict(conn: &Connection) -> HubResult<Option<(ConflictId, SpecId)>> {
    let sql = "SELECT id,source_spec_id FROM spec_conflicts WHERE status='open' ORDER BY id LIMIT 1";
    Ok(conn.query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
}

/// 이을 수 있는 명세가 하나라도 있는가.
pub(super) fn has_specs(conn: &Connection) -> HubResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM specs WHERE status<>'archived')", [], |r| r.get(0))?)
}
