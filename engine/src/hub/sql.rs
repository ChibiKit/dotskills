//! 행 읽기와 한 트랜잭션 안에서 여러 저장 연산이 함께 쓰는 조각. 이벤트 기록과 번호 발급도 여기 있다.
use super::brief;
use super::commit::CommitSource;
use super::store::{ImportIssue, IssueFilter, IssuePatch, IssueSummary, NewEvent, NewIssue, NewNode, NewSpec, NodePatch};
use super::dag::Dag;
use super::types::*;
use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Params, Row};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};

pub(super) const SYSTEM: &str = "hub";

pub(super) fn all<T>(
    conn: &Connection,
    sql: &str,
    args: impl Params,
    map: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
) -> HubResult<Vec<T>> {
    Ok(conn.prepare_cached(sql)?.query_map(args, map)?.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn one<T>(
    conn: &Connection,
    sql: &str,
    entity: &'static str,
    id: impl rusqlite::ToSql + std::fmt::Display,
    map: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>,
) -> HubResult<T> {
    conn.query_row(sql, [&id], map).optional()?.ok_or_else(|| HubError::not_found(entity, id))
}

pub(super) fn spec(conn: &Connection, id: SpecId) -> HubResult<Spec> {
    one(conn, "SELECT * FROM specs WHERE id=?1", "spec", id, spec_row)
}

pub(super) fn spec_by_title(conn: &Connection, title: &str) -> HubResult<Option<Spec>> {
    Ok(conn.query_row("SELECT * FROM specs WHERE title=?1 ORDER BY rowid LIMIT 1", [title], spec_row).optional()?)
}

pub(super) fn node(conn: &Connection, id: NodeId) -> HubResult<Node> {
    one(conn, "SELECT * FROM nodes WHERE id=?1", "node", id, node_row)
}

pub(super) fn issue(conn: &Connection, id: IssueId) -> HubResult<Issue> {
    one(conn, "SELECT * FROM issues WHERE id=?1", "issue", id, issue_row)
}

pub(super) fn issue_by_ref(conn: &Connection, external_ref: &str) -> HubResult<Option<Issue>> {
    Ok(conn.query_row("SELECT * FROM issues WHERE external_ref=?1", [external_ref], issue_row).optional()?)
}

pub(super) fn issues(conn: &Connection, filter: IssueFilter) -> HubResult<Vec<Issue>> {
    // `?1 IS NULL OR status=?1` 한 문장으로 적으면 색인을 쓰지 못한다.
    let sql = match (filter.status, filter.spec_id) {
        (None, None) => "SELECT * FROM issues WHERE ?1 IS NULL AND ?2 IS NULL ORDER BY rowid",
        (Some(_), None) => "SELECT * FROM issues WHERE status=?1 AND ?2 IS NULL ORDER BY rowid",
        (None, Some(_)) => "SELECT * FROM issues WHERE ?1 IS NULL AND spec_id=?2 ORDER BY rowid",
        (Some(_), Some(_)) => "SELECT * FROM issues WHERE status=?1 AND spec_id=?2 ORDER BY rowid",
    };
    all(conn, sql, params![filter.status, filter.spec_id], issue_row)
}

/// 이슈마다 여러 번 나눠 읽으므로 `HubStore::read` 안에서 부른다.
pub(super) fn issue_summaries(conn: &Connection, filter: IssueFilter) -> HubResult<Vec<IssueSummary>> {
    let count = |sql: &str, id: IssueId| conn.prepare_cached(sql)?.query_row([id], |r| r.get(0));
    let constraints = "SELECT count(*) FROM nodes WHERE issue_id=?1 AND kind='Constraint' AND superseded=0";
    let summary = |issue: Issue| {
        Ok(IssueSummary {
            claims: claims(conn, Some(issue.id), true)?,
            stamps: stamps(conn, issue.id)?,
            artifact_count: count("SELECT count(*) FROM artifacts WHERE issue_id=?1", issue.id)?,
            constraint_count: count(constraints, issue.id)?,
            issue,
        })
    };
    issues(conn, filter)?.into_iter().map(summary).collect()
}

pub(super) fn nodes_of_spec(conn: &Connection, id: SpecId) -> HubResult<Vec<Node>> {
    all(conn, "SELECT * FROM nodes WHERE spec_id=?1 ORDER BY position,rowid", [id], node_row)
}

pub(super) fn nodes_of_issue(conn: &Connection, id: IssueId) -> HubResult<Vec<Node>> {
    all(conn, "SELECT * FROM nodes WHERE issue_id=?1 ORDER BY position,rowid", [id], node_row)
}

pub(super) fn stamps(conn: &Connection, id: IssueId) -> HubResult<Vec<Stamp>> {
    all(conn, "SELECT * FROM stamps WHERE issue_id=?1 ORDER BY id", [id], stamp_row)
}

pub(super) fn claims(conn: &Connection, issue_id: Option<IssueId>, active_only: bool) -> HubResult<Vec<Claim>> {
    let sql = "SELECT * FROM claims WHERE (?1 IS NULL OR issue_id=?1) AND (active=1 OR NOT ?2) ORDER BY id";
    all(conn, sql, params![issue_id, active_only], claim_row)
}

pub(super) fn edges(conn: &Connection) -> HubResult<Vec<(IssueId, Vec<IssueId>)>> {
    all(conn, "SELECT id,needs_json FROM issues", [], |r| Ok((r.get(0)?, from_text(r, "needs_json")?)))
}

pub(super) fn check_needs(tx: &Connection, id: IssueId, needs: &[IssueId]) -> HubResult<()> {
    let others = edges(tx)?.into_iter().filter(|(other, _)| *other != id);
    Dag::new(others.chain([(id, needs.to_vec())]))?;
    needs.iter().try_for_each(|need| issue(tx, *need).map(drop))
}

/// 지워도 번호를 다시 쓰지 않도록 마지막 번호를 `hub_meta` 에 둔다.
pub(super) fn next_number(tx: &Connection, prefix: &str) -> HubResult<u32> {
    let sql = "INSERT INTO hub_meta(key,value) VALUES(?1,'1')
        ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1 RETURNING CAST(value AS INTEGER)";
    Ok(tx.query_row(sql, [format!("last_id:{prefix}")], |r| r.get(0))?)
}

/// 시각을 UTC 로 맞춘다. 비우면 지금이다.
pub(super) fn timestamp(text: Option<&str>) -> HubResult<String> {
    let time = match text {
        None => Utc::now(),
        Some(text) => DateTime::parse_from_rfc3339(text)
            .map_err(|e| HubError::invalid(format!("{text:?} is not an RFC 3339 time: {e}")))?
            .with_timezone(&Utc),
    };
    Ok(time.to_rfc3339_opts(SecondsFormat::Millis, true))
}

/// 지금. 시계가 그대로거나 뒤로 갔으면 `before` 바로 다음이다. 고칠 때마다 달라져야 고친 것을 시각으로 알아본다.
pub(super) fn later_than(before: &str) -> HubResult<String> {
    let now = timestamp(None)?;
    if now.as_str() > before {
        return Ok(now);
    }
    let Ok(before) = DateTime::parse_from_rfc3339(before) else { return Ok(now) };
    Ok((before + chrono::Duration::milliseconds(1)).with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true))
}

pub(super) fn required(field: &'static str, value: &str) -> HubResult<()> {
    if value.trim().is_empty() {
        return Err(InputProblem::EmptyField { field }.into());
    }
    Ok(())
}

pub(super) fn actor(name: &str) -> &str {
    if name.trim().is_empty() { SYSTEM } else { name }
}

pub(super) fn set<T>(slot: &mut T, value: Option<T>) {
    if let Some(value) = value {
        *slot = value;
    }
}

pub(super) fn patterns(raw: &[String]) -> HubResult<Vec<PathPattern>> {
    raw.iter().map(|p| p.parse()).collect()
}

pub(super) fn list(items: &[PathPattern]) -> String {
    items.iter().map(PathPattern::as_str).collect::<Vec<_>>().join(", ")
}

pub(super) fn text(value: &impl Serialize) -> String {
    json!(value).to_string()
}

pub(super) fn from_text<T: DeserializeOwned>(r: &Row<'_>, column: &str) -> rusqlite::Result<T> {
    let text: String = r.get(column)?;
    serde_json::from_str(&text).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

pub(super) fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 끝난 이슈는 내용도, 붙은 노드도 바꿀 수 없다.
pub(super) fn ensure_open(issue: &Issue) -> HubResult<()> {
    if issue.status == IssueStatus::Done {
        return Err(InputProblem::IssueDone { id: issue.id }.into());
    }
    Ok(())
}

pub(super) fn ensure_owner_open(tx: &Connection, issue_id: Option<IssueId>) -> HubResult<()> {
    issue_id.map_or(Ok(()), |id| ensure_open(&issue(tx, id)?))
}

pub(super) fn ensure_all_mutable(nodes: &[Node]) -> HubResult<()> {
    nodes.iter().try_for_each(Node::ensure_mutable)
}

pub(super) fn check_owner(tx: &Connection, spec_id: Option<SpecId>, issue_id: Option<IssueId>) -> HubResult<()> {
    spec_id.map(|id| spec(tx, id)).transpose()?;
    issue_id.map(|id| issue(tx, id)).transpose()?;
    Ok(())
}

pub(super) fn insert_spec(tx: &Connection, new: &NewSpec) -> HubResult<Spec> {
    required("title", &new.title)?;
    required("northStar", &new.north_star)?;
    let id = SpecId::from_number(next_number(tx, SpecId::PREFIX)?);
    Ok(tx.query_row(
        "INSERT INTO specs(id,title,north_star,status,created_by,created_at,updated_at)
         VALUES(?1,?2,?3,'draft',?4,?5,?5) RETURNING *",
        params![id, new.title, new.north_star, actor(&new.created_by), timestamp(None)?],
        spec_row,
    )?)
}

/// 지금의 명세와 노드를 통째로 남긴다.
pub(super) fn snapshot(tx: &Connection, spec: &Spec, author: &str, note: Note<'_>) -> HubResult<SpecRevision> {
    let mut content = json!({ "spec": spec, "nodes": nodes_of_spec(tx, spec.id)? });
    let note = match note {
        Note::Text(text) => text.to_owned(),
        Note::Node(edited) => {
            content[NODE_EDITED] = json!(edited);
            format!("{} {}", edited.node_id, edited.change.name())
        }
    };
    Ok(tx.query_row(
        "INSERT INTO spec_revisions(spec_id,version,snapshot_json,author,note,created_at)
         VALUES(?1,?2,?3,?4,?5,?6) RETURNING *",
        params![spec.id, spec.version, content.to_string(), actor(author), note, timestamp(None)?],
        revision_row,
    )?)
}

pub(super) fn insert_node(tx: &Connection, new: &NewNode) -> HubResult<Node> {
    required("title", &new.title)?;
    if new.spec_id.is_none() && new.issue_id.is_none() {
        return Err(HubError::invalid("a node needs a specId or an issueId"));
    }
    check_owner(tx, new.spec_id, new.issue_id)?;
    let id = NodeId::from_number(next_number(tx, NodeId::PREFIX)?);
    Ok(tx.query_row(
        "INSERT INTO nodes(id,spec_id,issue_id,kind,title,body,priority,checked,immutable,position,created_by,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,
         coalesce(?12,(SELECT coalesce(max(position)+1,0) FROM nodes WHERE spec_id IS ?2 AND (?2 IS NOT NULL OR issue_id=?3))),
         ?10,?11,?11) RETURNING *",
        params![
            id, new.spec_id, new.issue_id, new.kind, new.title, new.body, new.priority, new.checked, new.immutable,
            actor(&new.created_by), timestamp(None)?, new.position
        ],
        node_row,
    )?)
}

pub(super) fn patch_node(tx: &Connection, mut node: Node, patch: &NodePatch) -> HubResult<Node> {
    node.ensure_mutable()?;
    let patch = patch.clone();
    set(&mut node.title, patch.title);
    set(&mut node.body, patch.body);
    set(&mut node.priority, patch.priority);
    set(&mut node.checked, patch.checked);
    required("title", &node.title)?;
    node.updated_at = later_than(&node.updated_at)?;
    tx.execute(
        "UPDATE nodes SET title=?2,body=?3,priority=?4,checked=?5,updated_at=?6 WHERE id=?1",
        params![node.id, node.title, node.body, node.priority, node.checked, node.updated_at],
    )?;
    Ok(node)
}

pub(super) fn node_event(node: &Node) -> &'static str {
    if node.spec_id.is_some() { "spec.updated" } else { "issue.updated" }
}

pub(super) fn log_node(tx: &Connection, node: &Node, agent: &str, kind: &str, change: &str) -> HubResult<()> {
    if let Some(id) = node.spec_id {
        tx.execute("UPDATE specs SET updated_at=?2 WHERE id=?1", params![id, timestamp(None)?])?;
    }
    let summary = format!("{} {change}: {}", node.kind, node.title);
    let payload = json!({ "nodeId": node.id, "nodeKind": node.kind, "change": change });
    log(tx, node.issue_id, node.spec_id, agent, kind, &summary, payload)
}

pub(super) fn insert_issue(tx: &Connection, new: &NewIssue) -> HubResult<Issue> {
    required("title", &new.title)?;
    check_owner(tx, new.spec_id, new.parent_id)?;
    let id = IssueId::from_number(next_number(tx, IssueId::PREFIX)?);
    check_needs(tx, id, &new.needs)?;
    let now = timestamp(None)?;
    let issue = Issue {
        id,
        spec_id: new.spec_id,
        parent_id: new.parent_id,
        external_ref: new.external_ref.clone(),
        title: new.title.clone(),
        goal: new.goal.clone(),
        status: IssueStatus::Todo,
        priority: new.priority,
        assignee: new.assignee.clone(),
        owns: patterns(&new.owns)?,
        reads: patterns(&new.reads)?,
        needs: new.needs.clone(),
        fails: new.fails.clone(),
        verify_cmd: new.verify_cmd.clone(),
        created_at: now.clone(),
        updated_at: now,
    };
    save_new_issue(tx, &issue)?;
    log(tx, Some(id), issue.spec_id, &new.created_by, "issue.created", &issue.title, json!({}))?;
    Ok(issue)
}

/// 상태를 뺀 내용을 고친다.
pub(super) fn edit_issue(tx: &Connection, mut issue: Issue, patch: &IssuePatch, agent: &str) -> HubResult<Issue> {
    ensure_open(&issue)?;
    let (id, patch) = (issue.id, patch.clone());
    let before = brief::scope_hash(tx, &issue)?;
    set(&mut issue.title, patch.title);
    set(&mut issue.goal, patch.goal);
    set(&mut issue.priority, patch.priority);
    set(&mut issue.assignee, patch.assignee);
    set(&mut issue.owns, patch.owns.map(|p| patterns(&p)).transpose()?);
    set(&mut issue.reads, patch.reads.map(|p| patterns(&p)).transpose()?);
    set(&mut issue.fails, patch.fails);
    set(&mut issue.verify_cmd, patch.verify_cmd);
    required("title", &issue.title)?;
    if let Some(needs) = patch.needs {
        issue.needs = needs;
        check_needs(tx, id, &issue.needs)?;
    }
    if let Some(spec_id) = patch.spec_id {
        check_owner(tx, spec_id, None)?;
        issue.spec_id = spec_id;
    }
    if let Some(parent) = patch.parent_id {
        check_parent(tx, id, parent)?;
        issue.parent_id = parent;
    }
    issue.updated_at = timestamp(None)?;
    tx.execute(
        "UPDATE issues SET title=?2,goal=?3,priority=?4,assignee=?5,owns_json=?6,reads_json=?7,needs_json=?8,
         fails_json=?9,verify_cmd=?10,updated_at=?11,spec_id=?12,parent_id=?13 WHERE id=?1",
        params![
            id, issue.title, issue.goal, issue.priority, issue.assignee, text(&issue.owns), text(&issue.reads),
            text(&issue.needs), text(&issue.fails), issue.verify_cmd, issue.updated_at, issue.spec_id, issue.parent_id
        ],
    )?;
    let payload = json!({ "scopeChanged": brief::scope_hash(tx, &issue)? != before });
    log(tx, Some(id), issue.spec_id, agent, "issue.updated", &issue.title, payload)?;
    Ok(issue)
}

/// 상태를 바꾸는 유일한 길. 허용된 이동이고 필요한 증거가 있어야 한다. 끝나거나 취소되면 잡고 있던 경로를 놓는다.
pub(super) fn move_issue(tx: &Connection, mut issue: Issue, to: IssueStatus, agent: &str, commits: &CommitSource) -> HubResult<Issue> {
    let step = issue.status.transition(to)?.authorize(issue.id, || Evidence::of(tx, &issue, commits))?;
    let mut payload = json!({ "from": step.from(), "to": step.to() });
    if step.to() == IssueStatus::Done {
        // 끝내면 지시의 해시가 바뀐다. `hub guard-check` 가 완료 직전의 체크포인트와 견줄 수 있게 남긴다.
        payload["briefHash"] = json!(brief::current_hash(tx, &issue)?);
    }
    issue.status = step.to();
    issue.updated_at = timestamp(None)?;
    tx.execute("UPDATE issues SET status=?2,updated_at=?3 WHERE id=?1", params![issue.id, issue.status, issue.updated_at])?;
    let summary = format!("{} -> {}", step.from(), step.to());
    if issue.status.is_closed() {
        release(tx, &issue, None, agent)?;
    }
    super::daemon::wake(tx, &issue, &mut payload)?;
    log(tx, Some(issue.id), issue.spec_id, agent, "issue.status", &summary, payload)?;
    Ok(issue)
}

/// 같은 `external_ref` 가 있으면 그 이슈와 거짓을 돌려준다.
pub(super) fn import_issue(tx: &Connection, new: &ImportIssue) -> HubResult<(Issue, bool)> {
    required("external_ref", &new.external_ref)?;
    if let Some(found) = issue_by_ref(tx, &new.external_ref)? {
        return Ok((found, false));
    }
    let created = timestamp(new.created_at.as_deref())?;
    let updated = new.updated_at.as_deref().map_or(Ok(created.clone()), |t| timestamp(Some(t)))?;
    let issue = Issue {
        id: IssueId::from_number(next_number(tx, IssueId::PREFIX)?),
        spec_id: new.spec_id,
        parent_id: None,
        external_ref: Some(new.external_ref.clone()),
        title: new.title.clone(),
        goal: new.goal.clone(),
        status: new.status,
        priority: new.priority,
        assignee: new.assignee.clone(),
        owns: Vec::new(),
        reads: Vec::new(),
        needs: Vec::new(),
        fails: Vec::new(),
        verify_cmd: String::new(),
        created_at: created,
        updated_at: updated,
    };
    save_new_issue(tx, &issue)?;
    let payload = json!({ "externalRef": new.external_ref, "status": new.status });
    log(tx, Some(issue.id), issue.spec_id, SYSTEM, "issue.imported", &issue.title, payload)?;
    Ok((issue, true))
}

/// 묶음 관계가 돌고 돌면 거절한다.
fn check_parent(tx: &Connection, id: IssueId, parent: Option<IssueId>) -> HubResult<()> {
    if let Some(parent) = parent {
        issue(tx, parent)?;
        let links: Vec<(IssueId, Option<IssueId>)> =
            all(tx, "SELECT id,parent_id FROM issues WHERE id<>?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let links = links.into_iter().map(|(child, up)| (child, up.into_iter().collect()));
        Dag::new(links.chain([(id, vec![parent])]))?;
    }
    Ok(())
}

pub(super) fn set_parent(tx: &Connection, id: IssueId, parent: Option<IssueId>) -> HubResult<Issue> {
    let mut child = issue(tx, id)?;
    check_parent(tx, id, parent)?;
    tx.execute("UPDATE issues SET parent_id=?2 WHERE id=?1", params![id, parent])?;
    child.parent_id = parent;
    log(tx, Some(id), child.spec_id, SYSTEM, "issue.updated", &child.title, json!({ "parentId": parent }))?;
    Ok(child)
}

pub(super) fn save_new_issue(tx: &Connection, i: &Issue) -> HubResult<()> {
    required("title", &i.title)?;
    tx.execute(
        "INSERT INTO issues(id,spec_id,parent_id,external_ref,title,goal,status,priority,assignee,owns_json,reads_json,
         needs_json,fails_json,verify_cmd,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        params![
            i.id, i.spec_id, i.parent_id, i.external_ref, i.title, i.goal, i.status, i.priority, i.assignee,
            text(&i.owns), text(&i.reads), text(&i.needs), text(&i.fails), i.verify_cmd, i.created_at, i.updated_at
        ],
    )?;
    Ok(())
}

pub(super) fn release(tx: &Connection, issue: &Issue, only: Option<&str>, by: &str) -> HubResult<usize> {
    let count = tx.execute(
        "UPDATE claims SET active=0,released_at=?3 WHERE issue_id=?1 AND active=1 AND (?2 IS NULL OR agent=?2)",
        params![issue.id, only, timestamp(None)?],
    )?;
    if count > 0 {
        let summary = format!("{count} claims released");
        log(tx, Some(issue.id), issue.spec_id, by, "claim.released", &summary, json!({ "count": count }))?;
    }
    Ok(count)
}

pub(super) fn log(
    tx: &Connection,
    issue_id: Option<IssueId>,
    spec_id: Option<SpecId>,
    agent: &str,
    kind: &str,
    summary: &str,
    payload: Value,
) -> HubResult<()> {
    let (agent, kind, summary) = (actor(agent).into(), kind.into(), summary.into());
    insert_event(tx, &NewEvent { agent, kind, summary, issue_id, spec_id, payload, created_at: None }).map(drop)
}

pub(super) fn insert_event(tx: &Connection, new: &NewEvent) -> HubResult<Event> {
    required("agent", &new.agent)?;
    required("kind", &new.kind)?;
    check_owner(tx, new.spec_id, new.issue_id)?;
    let payload = if new.payload.is_null() { "{}".into() } else { new.payload.to_string() };
    Ok(tx.query_row(
        "INSERT INTO events(issue_id,spec_id,agent,kind,summary,payload_json,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7) RETURNING *",
        params![
            new.issue_id, new.spec_id, new.agent, new.kind, new.summary, payload, timestamp(new.created_at.as_deref())?
        ],
        event_row,
    )?)
}

pub(super) fn insert_event_once(tx: &Connection, new: &NewEvent) -> HubResult<Option<Event>> {
    let Some(key) = new.payload["id"].as_str() else {
        return Err(HubError::invalid("payload.id must be a string"));
    };
    let sql = "SELECT EXISTS(SELECT 1 FROM events WHERE issue_id IS ?3 AND kind=?1 AND json_extract(payload_json,'$.id')=?2)";
    let known: bool = tx.query_row(sql, params![new.kind, key, new.issue_id], |r| r.get(0))?;
    if known { Ok(None) } else { insert_event(tx, new).map(Some) }
}

/// 열 이름과 필드 이름이 같은 표를 그대로 읽는다. 이름이 다른 JSON 열만 따로 적는다.
macro_rules! row {
    ($name:ident -> $ty:ident { $($field:ident),+ $(; $($json:ident = $column:literal),+)? }) => {
        pub(super) fn $name(r: &Row<'_>) -> rusqlite::Result<$ty> {
            Ok($ty { $($field: r.get(stringify!($field))?,)+ $($($json: from_text(r, $column)?,)+)? })
        }
    };
}
row!(spec_row -> Spec { id, title, north_star, status, version, created_by, created_at, updated_at });
/// 개정 기록의 JSON 에서 `NodeEdited` 를 두는 칸. 표를 바꾸지 않아 옛 판도 같은 파일을 읽는다.
const NODE_EDITED: &str = "nodeEdited";

pub(super) fn revision_row(r: &Row<'_>) -> rusqlite::Result<SpecRevision> {
    let mut snapshot: Value = from_text(r, "snapshot_json")?;
    // 이 칸이 없던 때의 기록은 서버가 쓴 것인지 알 수 없어 적힌 글 그대로 보여 준다.
    let node_edited = snapshot.as_object_mut().and_then(|all| all.remove(NODE_EDITED)).and_then(|found| serde_json::from_value(found).ok());
    Ok(SpecRevision {
        id: r.get("id")?,
        spec_id: r.get("spec_id")?,
        version: r.get("version")?,
        snapshot,
        author: r.get("author")?,
        note: r.get("note")?,
        node_edited,
        created_at: r.get("created_at")?,
    })
}
row!(node_row -> Node {
    id, spec_id, issue_id, kind, title, body, priority, checked, immutable, superseded, superseded_by, position, created_by, created_at, updated_at
});
row!(issue_row -> Issue {
    id, spec_id, parent_id, external_ref, title, goal, status, priority, assignee, verify_cmd, created_at, updated_at;
    owns = "owns_json", reads = "reads_json", needs = "needs_json", fails = "fails_json"
});
row!(claim_row -> Claim { id, issue_id, agent, pattern, mode, active, claimed_at, released_at });
row!(stamp_row -> Stamp {
    id, issue_id, stage, commit_sha, test_cmd, test_summary, reviewer_model, author_model, artifact_sha256, verdict, notes, created_at, brief_scope_hash
});
row!(stored_event -> Event { seq, issue_id, spec_id, agent, kind, summary, created_at; payload = "payload_json" });

/// 규칙 충돌 이벤트는 글을 나눈 `clash` 를 함께 싣는다.
pub(super) fn event_row(r: &Row<'_>) -> rusqlite::Result<Event> {
    let mut event = stored_event(r)?;
    if event.kind.starts_with("conflict.") {
        if let (Some(clash), Value::Object(payload)) = (RuleClash::parse(&event.summary), &mut event.payload) {
            payload.insert("clash".into(), json!(clash));
        }
    }
    Ok(event)
}

row!(artifact_row -> Artifact {
    id, issue_id, spec_id, title, mime_type, rel_path, sha256, size_bytes, created_by, created_at
});
