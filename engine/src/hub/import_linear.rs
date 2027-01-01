//! Linear 내보내기를 한 트랜잭션으로 옮긴다. 도중에 틀리거나 검증이 어긋나면 아무것도 남지 않는다.
use super::intel::{revise, ReviseSpec};
use super::sql::*;
use super::store::{HubStore, ImportIssue, NewEvent, NewSpec};
use super::types::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fmt;

const AGENT: &str = "linear";
const COMMENT: &str = "linear.comment";
const PROJECT: &str = "linear.project";
const ISSUE: &str = "linear.issue";

impl HubStore {
    /// 다시 불러도 늘지 않는다. 지난번과 달라진 항목은 내보내기를 따르고, 그대로인 항목은 허브에서 고친 것을 남긴다.
    /// `verify` 는 저장된 내용이 내보내기와 다르면 전체를 되돌린다. `forced` 를 주면 모든 이슈를 그 명세에 묶는다.
    pub fn import_linear(&mut self, bytes: &[u8], forced: Option<SpecId>, verify: bool) -> HubResult<Value> {
        let export: Value = serde_json::from_slice(bytes).map_err(|e| HubError::invalid(format!("invalid export: {e}")))?;
        self.write(|tx| run(tx, &export, forced, verify))
    }
}

fn field<'a>(v: &'a Value, key: &str) -> HubResult<&'a str> {
    v[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| HubError::invalid(format!("invalid export: {key} is required")))
}

fn array<'a>(v: &'a Value, key: &str) -> HubResult<&'a [Value]> {
    match v.get(key) {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        Some(_) => Err(HubError::invalid(format!("invalid export: {key} must be an array"))),
    }
}

fn status(v: &Value) -> IssueStatus {
    let name = v.as_str().or(v["name"].as_str()).unwrap_or("");
    match name.to_lowercase().as_str() {
        "in progress" | "inprogress" | "started" => IssueStatus::InProgress,
        "review" | "in review" | "r1review" => IssueStatus::R1Review,
        "r1fix" => IssueStatus::R1Fix,
        "r2pass" => IssueStatus::R2Pass,
        "done" | "completed" => IssueStatus::Done,
        "cancelled" | "canceled" | "duplicate" => IssueStatus::Canceled,
        _ => IssueStatus::Todo,
    }
}

fn priority(v: &Value) -> IssuePriority {
    match v.as_u64() {
        Some(1) => IssuePriority::P0,
        Some(2) => IssuePriority::P1,
        Some(3) => IssuePriority::P2,
        Some(4) => IssuePriority::P3,
        _ => v.as_str().and_then(|s| s.parse().ok()).unwrap_or_default(),
    }
}

/// 명세에는 빈 의도를 둘 수 없으므로 설명이 없는 프로젝트는 이름을 쓴다. 원본은 이벤트에 그대로 남는다.
fn north_star<'a>(project: &'a Value, name: &'a str) -> &'a str {
    project["description"].as_str().filter(|d| !d.trim().is_empty()).unwrap_or(name)
}

fn external_ref(identifier: &str) -> String {
    format!("linear:{identifier}")
}

/// 내보내기에 `assignee` 가 없으면 `None`, 비어 있으면 빈 글자.
fn assignee(issue: &Value) -> Option<String> {
    let v = issue.get("assignee")?;
    Some(v.as_str().or(v["displayName"].as_str()).or(v["name"].as_str()).unwrap_or("").into())
}

/// 비어 있지 않은 글자. 빈 칸만 있으면 없는 것과 같다.
fn filled<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v[key].as_str().filter(|text| !text.trim().is_empty())
}

/// 프로젝트를 가르는 열쇠. 이름은 겹칠 수 있으므로 외부 ID 가 없을 때만 쓴다.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum ProjectKey {
    Id(String),
    Name(String),
}

impl ProjectKey {
    fn of(project: &Value) -> HubResult<Self> {
        let name = field(project, "name")?;
        Ok(match filled(project, "id") {
            Some(id) => Self::Id(id.into()),
            None => Self::Name(name.into()),
        })
    }

    fn meta(&self) -> String {
        match self {
            Self::Id(id) => format!("linear.project:{id}"),
            Self::Name(name) => format!("linear.project-name:{name}"),
        }
    }
}

impl fmt::Display for ProjectKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (Self::Id(text) | Self::Name(text)) = self;
        f.write_str(text)
    }
}

type Projects = Vec<(ProjectKey, Value)>;

/// 내보내기의 프로젝트와, 이슈에만 나오는 프로젝트. 이슈의 순서가 결과를 바꾸지 않도록 ID 가 있는 것부터 모은다.
fn projects(export: &Value, issues: &[Value]) -> HubResult<Projects> {
    let mut out = Projects::new();
    for p in if export.is_array() { &[] } else { array(export, "projects")? } {
        let key = ProjectKey::of(p)?;
        if out.iter().any(|(other, _)| *other == key) {
            return Err(HubError::invalid(format!("invalid export: project {key} appears twice")));
        }
        out.push((key, p.clone()));
    }
    let (keyed, named): (Vec<&Value>, Vec<&Value>) = issues.iter().partition(|i| filled(i, "projectId").is_some());
    for i in keyed.into_iter().chain(named) {
        if filled(i, "projectName").is_some() && project_of(&out, i)?.is_none() {
            let p = json!({ "name": i["projectName"], "id": i["projectId"] });
            out.push((ProjectKey::of(&p)?, p));
        }
    }
    Ok(out)
}

/// 이슈가 속한 프로젝트의 자리. ID 가 있으면 그 ID 로만 찾는다. 이름만 있으면 ID 없는 프로젝트가 먼저고, 없으면 그 이름이 하나뿐일 때만 잇는다.
fn project_of(projects: &Projects, issue: &Value) -> HubResult<Option<usize>> {
    let at = |wanted: ProjectKey| projects.iter().position(|(key, _)| *key == wanted);
    if let Some(id) = filled(issue, "projectId") {
        return Ok(at(ProjectKey::Id(id.into())));
    }
    let Some(name) = filled(issue, "projectName") else { return Ok(None) };
    if let Some(at) = at(ProjectKey::Name(name.into())) {
        return Ok(Some(at));
    }
    let mut found = projects.iter().enumerate().filter(|(_, (_, p))| p["name"] == name).map(|(at, _)| at);
    match (found.next(), found.next()) {
        (at, None) => Ok(at),
        (_, Some(_)) => Err(HubError::invalid(format!("invalid export: several projects are named {name}; give projectId"))),
    }
}

/// 같은 제목의 명세. 외부 ID 로 옮긴 명세는 그 프로젝트의 것이므로 뺀다.
fn unkeyed_spec(tx: &Connection, title: &str) -> HubResult<Option<SpecId>> {
    let sql = "SELECT id FROM specs WHERE title=?1
        AND id NOT IN (SELECT value FROM hub_meta WHERE key GLOB 'linear.project:*') ORDER BY rowid LIMIT 1";
    Ok(tx.query_row(sql, [title], |r| r.get(0)).optional()?)
}

fn mapped(tx: &Connection, key: &ProjectKey) -> HubResult<Option<SpecId>> {
    Ok(tx.query_row("SELECT value FROM hub_meta WHERE key=?1", [key.meta()], |r| r.get(0)).optional()?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Change {
    Created,
    Updated,
    Unchanged,
}

struct ProjectSpec {
    id: SpecId,
    change: Change,
    /// 전에 만든 명세가 지워졌거나 다른 프로젝트가 차지하고 있어 새로 만들었다.
    lost: bool,
}

/// 프로젝트의 명세를 찾거나 만든다. `used` 는 이번에 다른 프로젝트가 이미 차지한 명세.
fn project(tx: &Connection, key: &ProjectKey, p: &Value, known: &[Event], used: &HashSet<SpecId>) -> HubResult<ProjectSpec> {
    let name = field(p, "name")?;
    let before = mapped(tx, key)?;
    let held = match before.filter(|id| !used.contains(id)).map(|id| spec(tx, id)).transpose() {
        Err(HubError::NotFound { .. }) => None,
        other => other?,
    };
    if let Some(held) = held {
        let last = known.iter().rfind(|e| e.spec_id == Some(held.id) && ProjectKey::of(&e.payload).is_ok_and(|k| k == *key));
        if last.is_some_and(|e| e.payload == *p) {
            return Ok(ProjectSpec { id: held.id, change: Change::Unchanged, lost: false });
        }
        let star = if p["description"].is_string() { north_star(p, name) } else { &held.north_star };
        if (held.title.as_str(), held.north_star.as_str()) != (name, star) {
            let (title, north_star) = (Some(name.into()), Some(star.into()));
            let change = ReviseSpec { title, north_star, note: "imported".into(), author: AGENT.into(), ..ReviseSpec::default() };
            let _ = revise(tx, held.id, &change)?;
        }
        log(tx, None, Some(held.id), AGENT, PROJECT, name, p.clone())?;
        return Ok(ProjectSpec { id: held.id, change: Change::Updated, lost: false });
    }
    // ID 가 없는 프로젝트는 이름이 곧 신원이므로 같은 제목의 명세를 이어 쓴다.
    let same_title = match key {
        ProjectKey::Name(_) => unkeyed_spec(tx, name)?.filter(|id| !used.contains(id)),
        ProjectKey::Id(_) => None,
    };
    let (id, change) = match same_title {
        Some(id) => (id, Change::Unchanged),
        None => {
            let new = NewSpec { title: name.into(), north_star: north_star(p, name).into(), created_by: AGENT.into() };
            let spec = insert_spec(tx, &new)?;
            snapshot(tx, &spec, AGENT, "imported")?;
            (spec.id, Change::Created)
        }
    };
    let sql = "INSERT INTO hub_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value";
    tx.execute(sql, params![key.meta(), id])?;
    log(tx, None, Some(id), AGENT, PROJECT, name, p.clone())?;
    Ok(ProjectSpec { id, change, lost: before.is_some() })
}

/// 저장된 값이 내보내기와 다른 칸을 `issue EXT-1 status: expected "Done", found "Todo"` 꼴로 적는다.
fn compare(out: &mut Vec<String>, what: &str, fields: &[(&str, Value, Value)]) {
    let wrong = fields.iter().filter(|(_, want, have)| want != have);
    out.extend(wrong.map(|(name, want, have)| format!("{what} {name}: expected {want}, found {have}")));
}

/// 전에 옮긴 이슈를 새 내보내기에 맞춘다. 추적기에서 끝난 일도 담아야 하므로 상태 전이 규칙을 거치지 않는다.
/// 부모는 비워 두고 모두 맞춘 뒤에 잇는다. 부모와 자식이 뒤바뀌어도 도중에 순환이 생기지 않는다.
fn sync_issue(tx: &Connection, old: &Issue, new: &ImportIssue) -> HubResult<()> {
    required("title", &new.title)?;
    tx.execute(
        "UPDATE issues SET title=?2,goal=?3,status=?4,priority=?5,assignee=?6,spec_id=?7,parent_id=NULL,updated_at=?8 WHERE id=?1",
        params![
            old.id, new.title, new.goal, new.status, new.priority, new.assignee, new.spec_id,
            timestamp(new.updated_at.as_deref())?
        ],
    )?;
    if old.status != new.status {
        let payload = json!({ "from": old.status, "to": new.status });
        log(tx, Some(old.id), new.spec_id, AGENT, "issue.status", &format!("{} -> {}", old.status, new.status), payload)?;
    }
    if new.status.is_closed() {
        release(tx, old, None, AGENT)?;
    }
    Ok(())
}

/// 원본 댓글. 중복을 가를 `id` 가 없으면 내용의 해시를 넣는다.
fn comment(c: &Value) -> HubResult<Value> {
    if !c["body"].is_string() {
        return Err(HubError::invalid("invalid export: comment body is required"));
    }
    let id = match &c["id"] {
        Value::String(id) if !id.is_empty() => id.clone(),
        Value::Null | Value::String(_) => format!("{:x}", Sha256::digest(c.to_string())),
        other => other.to_string(),
    };
    let mut payload = c.clone();
    payload["id"] = json!(id);
    Ok(payload)
}

fn stored(tx: &Connection, kind: &str) -> HubResult<Vec<Event>> {
    all(tx, "SELECT * FROM events WHERE kind=?1 ORDER BY seq", [kind], event_row)
}

/// 이슈와 댓글 `id` 로 찾는 표.
type Comments = HashMap<(IssueId, String), Value>;

fn run(tx: &Connection, export: &Value, forced: Option<SpecId>, verify: bool) -> HubResult<Value> {
    let issues = export
        .as_array()
        .or_else(|| export["issues"].as_array())
        .ok_or_else(|| HubError::invalid("invalid export: issues array is required"))?;
    check_owner(tx, forced, None)?;
    let mut mismatches: Vec<String> = Vec::new();

    let projects = projects(export, issues)?;
    let known = stored(tx, PROJECT)?;
    let mut specs = Vec::new();
    let (mut projects_imported, mut projects_updated) = (0, 0);
    if let Some(id) = forced {
        for (_, p) in &projects {
            if !known.iter().any(|e| e.spec_id == Some(id) && e.payload == *p) {
                log(tx, None, Some(id), AGENT, PROJECT, field(p, "name")?, p.clone())?;
            }
        }
    } else {
        let mut used = HashSet::new();
        for (key, p) in &projects {
            let ProjectSpec { id, change, lost } = project(tx, key, p, &known, &used)?;
            used.insert(id);
            specs.push(id);
            match change {
                Change::Created => projects_imported += 1,
                Change::Updated => projects_updated += 1,
                Change::Unchanged => {}
            }
            if verify && lost {
                mismatches.push(format!("project {key}: its own spec is gone; import without --verify to create it again"));
            }
        }
    }
    if verify {
        let raw = stored(tx, PROJECT)?;
        let mut own = HashSet::new();
        for (at, (key, p)) in projects.iter().enumerate() {
            let (what, name) = (format!("project {key}"), field(p, "name")?);
            let id = match forced {
                Some(id) => id,
                None => {
                    let id = specs[at];
                    if mapped(tx, key)? != Some(id) || !own.insert(id) {
                        mismatches.push(format!("{what}: has no spec of its own"));
                    }
                    let spec = spec(tx, id)?;
                    compare(&mut mismatches, &what, &[("title", json!(name), json!(spec.title))]);
                    if p["description"].is_string() {
                        compare(&mut mismatches, &what, &[("northStar", json!(north_star(p, name)), json!(spec.north_star))]);
                    }
                    id
                }
            };
            if !raw.iter().any(|e| e.spec_id == Some(id) && e.payload == *p) {
                mismatches.push(format!("{what}: the original record is missing"));
            }
        }
    }

    // 이슈마다 마지막으로 옮긴 원본. 이것과 달라진 이슈만 내보내기에 맞춘다.
    let last: HashMap<IssueId, Event> = stored(tx, ISSUE)?.into_iter().filter_map(|e| Some((e.issue_id?, e))).collect();
    let mut seen = HashSet::new();
    let mut targets = Vec::new();
    let (mut issues_imported, mut issues_updated) = (0, 0);
    for i in issues {
        let key = field(i, "identifier")?;
        if !seen.insert(key) {
            return Err(HubError::invalid(format!("invalid export: {key} appears twice")));
        }
        let spec_id = match forced {
            Some(id) => Some(id),
            None => project_of(&projects, i)?.map(|at| specs[at]),
        };
        if spec_id.is_none() && filled(i, "projectId").is_some() {
            return Err(HubError::invalid(format!("invalid export: the project of {key} is missing")));
        }
        let owned = |k: &str| i[k].as_str().map(String::from);
        let named = assignee(i);
        let mut new = ImportIssue {
            external_ref: external_ref(key),
            title: field(i, "title")?.into(),
            goal: owned("description").unwrap_or_default(),
            status: status(&i["state"]),
            priority: priority(&i["priority"]),
            assignee: named.clone().unwrap_or_default(),
            spec_id,
            created_at: owned("createdAt"),
            updated_at: owned("updatedAt"),
        };
        let (issue, created) = import_issue(tx, &new)?;
        // 표에 자리가 없는 라벨 같은 값도 잃지 않는다. 댓글은 따로 남긴다.
        let mut raw = i.clone();
        raw.as_object_mut().map(|fields| fields.remove("comments"));
        let changed = created || last.get(&issue.id).is_none_or(|e| e.payload != raw || e.spec_id != spec_id);
        if changed {
            if created {
                issues_imported += 1;
            } else {
                issues_updated += 1;
                new.assignee = named.unwrap_or_else(|| issue.assignee.clone());
                sync_issue(tx, &issue, &new)?;
            }
            log(tx, Some(issue.id), spec_id, AGENT, ISSUE, &new.title, raw)?;
        }
        targets.push((i, key, issue.id, new, changed));
    }

    let (mut comments_seen, mut comments_imported) = (0, 0);
    let mut expected = Comments::new();
    for (i, key, id, new, changed) in &targets {
        let parent = match i["parentIdentifier"].as_str() {
            None => None,
            Some(p) => {
                let missing = || HubError::invalid(format!("invalid export: {p}, the parent of {key}, is missing"));
                Some(issue_by_ref(tx, &external_ref(p))?.ok_or_else(missing)?.id)
            }
        };
        if *changed && parent.is_some() {
            set_parent(tx, *id, parent)?;
        }
        if verify {
            let now = issue(tx, *id)?;
            // 위에서 고른 명세를 믿지 않고, 외부 ID 에 이어진 명세와 견준다.
            let own = match filled(i, "projectId").filter(|_| forced.is_none()) {
                Some(id) => mapped(tx, &ProjectKey::Id(id.into()))?,
                None => new.spec_id,
            };
            let fields = [
                ("title", json!(new.title), json!(now.title)),
                ("goal", json!(new.goal), json!(now.goal)),
                ("status", json!(new.status), json!(now.status)),
                ("priority", json!(new.priority), json!(now.priority)),
                ("specId", json!(own), json!(now.spec_id)),
                ("parentId", json!(parent), json!(now.parent_id)),
            ];
            compare(&mut mismatches, &format!("issue {key}"), &fields);
        }
        for c in array(i, "comments")? {
            comments_seen += 1;
            let payload = comment(c)?;
            let event = NewEvent {
                agent: actor_of(c).into(),
                kind: COMMENT.into(),
                summary: field_or_empty(c, "body").into(),
                issue_id: Some(*id),
                spec_id: new.spec_id,
                payload: payload.clone(),
                created_at: c["createdAt"].as_str().map(String::from),
            };
            comments_imported += usize::from(insert_event_once(tx, &event)?.is_some());
            if verify && expected.insert((*id, field(&payload, "id")?.into()), payload).is_some() {
                mismatches.push(format!("duplicate comment on {key}"));
            }
        }
    }
    if verify {
        let imported: HashSet<IssueId> = targets.iter().map(|(_, _, id, _, _)| *id).collect();
        let mut actual = Comments::new();
        for event in stored(tx, COMMENT)? {
            if let Some(id) = event.issue_id.filter(|id| imported.contains(id)) {
                actual.insert((id, field_or_empty(&event.payload, "id").into()), event.payload);
            }
        }
        let extra = actual.keys().filter(|key| !expected.contains_key(key)).map(|(id, c)| format!("unexpected comment {c} on {id}"));
        let wrong = expected.iter().filter(|(key, want)| actual.get(key) != Some(want)).map(|((id, c), _)| format!("comment {c} on {id}"));
        let mut differences: Vec<String> = extra.chain(wrong).collect();
        differences.sort();
        mismatches.extend(differences);
    }
    let mut report = json!({
        "projectsImported": projects_imported, "projectsUpdated": projects_updated,
        "projectsSkipped": projects.len() - projects_imported - projects_updated,
        "issuesImported": issues_imported, "issuesUpdated": issues_updated,
        "issuesSkipped": issues.len() - issues_imported - issues_updated,
        "commentsImported": comments_imported, "commentsSkipped": comments_seen - comments_imported,
        "verifyOk": verify.then_some(mismatches.is_empty()),
    });
    if !mismatches.is_empty() {
        report["mismatches"] = json!(mismatches);
        return Err(HubError::VerifyFailed { report });
    }
    Ok(report)
}

fn field_or_empty<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}

fn actor_of(comment: &Value) -> &str {
    comment["author"].as_str().filter(|a| !a.trim().is_empty()).unwrap_or(AGENT)
}
