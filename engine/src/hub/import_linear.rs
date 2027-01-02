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
    /// 담당자는 다른 칸이 달라져도 내보내기의 담당자가 바뀌었을 때만 따른다.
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

/// 내보내기의 한 칸. 생략은 모른다는 뜻이고 `null` 은 비웠다는 뜻이라 서로 바꿔 쓸 수 없다.
#[must_use]
#[derive(Debug, Clone, PartialEq, Eq)]
enum Given<T> {
    Missing,
    Null,
    Value(T),
}

impl<'a> Given<&'a Value> {
    fn of(v: &'a Value, key: &str) -> Self {
        match v.get(key) {
            None => Self::Missing,
            Some(Value::Null) => Self::Null,
            Some(value) => Self::Value(value),
        }
    }
}

/// 읽어 낸 담당자 이름. 빈 이름은 담을 수 없어 `null` 만이 담당자를 비운다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Assignee<'a>(&'a str);

impl<'a> Assignee<'a> {
    /// 이름 그대로이거나, 이름이 든 사용자 객체.
    fn read(v: &'a Value) -> Option<Self> {
        let names = [v.as_str(), v["displayName"].as_str(), v["name"].as_str()];
        names.into_iter().flatten().find(|name| !name.trim().is_empty()).map(Self)
    }
}

fn assignee<'a>(issue: &'a Value, of: &str) -> HubResult<Given<Assignee<'a>>> {
    Ok(match Given::of(issue, "assignee") {
        Given::Missing => Given::Missing,
        Given::Null => Given::Null,
        Given::Value(v) => Given::Value(Assignee::read(v).ok_or_else(|| {
            HubError::invalid(format!("invalid export: {of} assignee must be null, a name or an object with a name, found {v}"))
        })?),
    })
}

impl Given<Assignee<'_>> {
    /// 저장할 글자. 생략했으면 `kept` 를 남긴다.
    fn or_keep(&self, kept: &str) -> String {
        match self {
            Self::Missing => kept,
            Self::Null => "",
            Self::Value(Assignee(name)) => name,
        }
        .into()
    }
}

/// 다른 항목을 가리키는 ID. 도구에 따라 숫자로도 오므로 프로젝트·이슈·부모가 모두 이 함수로 읽어 `7` 과 `"7"` 을 같게 본다.
/// 빈 칸은 없는 것과 같고, 읽을 수 없는 값은 없는 척하지 않고 거절한다.
fn reference(v: &Value, key: &str, of: &str) -> HubResult<Option<String>> {
    match &v[key] {
        Value::Null => Ok(None),
        Value::String(id) => Ok(Some(id.clone()).filter(|id| !id.trim().is_empty())),
        Value::Number(id) if id.is_i64() || id.is_u64() => Ok(Some(id.to_string())),
        other @ (Value::Number(_) | Value::Bool(_) | Value::Array(_) | Value::Object(_)) => {
            Err(HubError::invalid(format!("invalid export: {of} {key} must be text or a whole number, found {other}")))
        }
    }
}

/// 적혀 있는 시각을 UTC 밀리초로 맞춘다.
fn time(v: &Value, key: &str, of: &str) -> HubResult<Option<String>> {
    let found = match Given::of(v, key) {
        Given::Missing | Given::Null => return Ok(None),
        Given::Value(found) => found,
    };
    let time = found.as_str().and_then(|text| timestamp(Some(text)).ok());
    time.map(Some).ok_or_else(|| HubError::invalid(format!("invalid export: {of} {key} must be an RFC 3339 time, found {found}")))
}

/// 견주기 위한 원본. 같은 뜻을 달리 적은 ID(`7` 과 `"7"`)와 시각(`Z` 와 `.000Z`)을 한 모양으로 맞춘다. 저장하는 원본은 바꾸지 않는다.
fn canonical(row: &Value) -> Value {
    let mut out = row.clone();
    let Some(fields) = out.as_object_mut() else { return out };
    let ids = ["id", "identifier", "projectId", "parentIdentifier"].map(|key| (key, reference(row, key, "row")));
    let times = ["createdAt", "updatedAt"].map(|key| (key, time(row, key, "row")));
    for (key, read) in ids.into_iter().chain(times) {
        match read {
            Ok(Some(text)) => fields.insert(key.into(), json!(text)),
            Ok(None) => fields.remove(key),
            // 읽을 수 없는 옛 기록은 적힌 그대로 견준다.
            Err(_) => None,
        };
    }
    out
}

fn same_row(a: &Value, b: &Value) -> bool {
    a == b || canonical(a) == canonical(b)
}

/// 이슈는 `updatedAt` 만 바뀐 것을 바뀌지 않은 것으로 본다. 맞출 칸이 없는데 맞추면 허브에서 고친 글만 지워진다.
/// 담당자는 생략할 수 있는 칸이라 여기서 빼고, 마지막으로 적힌 담당자와 따로 견준다.
fn same_issue(a: &Value, b: &Value) -> bool {
    let [a, b] = [a, b].map(|row| {
        let mut row = canonical(row);
        if let Some(fields) = row.as_object_mut() {
            fields.remove("updatedAt");
            fields.remove("assignee");
        }
        row
    });
    a == b
}

/// 저장하기 전에 읽어 둔 이슈 한 건. 틀린 칸은 여기서 거른다.
struct Entry<'a> {
    raw: &'a Value,
    key: String,
    project_id: Option<String>,
    project_name: Option<&'a str>,
    parent: Option<String>,
    assignee: Given<Assignee<'a>>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

impl<'a> Entry<'a> {
    fn read(raw: &'a Value) -> HubResult<Self> {
        let key = reference(raw, "identifier", "issue")?.ok_or_else(|| HubError::invalid("invalid export: identifier is required"))?;
        Ok(Self {
            project_id: reference(raw, "projectId", &key)?,
            project_name: raw["projectName"].as_str().filter(|name| !name.trim().is_empty()),
            parent: reference(raw, "parentIdentifier", &key)?,
            assignee: assignee(raw, &key)?,
            created_at: time(raw, "createdAt", &key)?,
            updated_at: time(raw, "updatedAt", &key)?,
            raw,
            key,
        })
    }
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
        Ok(match reference(project, "id", &format!("project {name}"))? {
            Some(id) => Self::Id(id),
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
fn projects(export: &Value, issues: &[Entry]) -> HubResult<Projects> {
    let mut out = Projects::new();
    for p in if export.is_array() { &[] } else { array(export, "projects")? } {
        let key = ProjectKey::of(p)?;
        if out.iter().any(|(other, _)| *other == key) {
            return Err(HubError::invalid(format!("invalid export: project {key} appears twice")));
        }
        out.push((key, p.clone()));
    }
    let listed = out.len();
    let (keyed, named): (Vec<&Entry>, Vec<&Entry>) = issues.iter().partition(|i| i.project_id.is_some());
    for i in keyed.into_iter().chain(named) {
        let Some(name) = i.project_name else { continue };
        match project_of(&out, i)? {
            None => {
                let p = json!({ "name": name, "id": i.project_id });
                out.push((ProjectKey::of(&p)?, p));
            }
            // 프로젝트 목록에 없는 ID 를 이슈마다 다르게 부르면 어느 이름이 맞는지 알 수 없다.
            Some(at) if at >= listed && out[at].1["name"] != name => {
                let mut names = [name, field(&out[at].1, "name")?];
                names.sort_unstable();
                let (key, [one, other]) = (&out[at].0, names);
                return Err(HubError::invalid(format!("invalid export: project {key} is named both {one:?} and {other:?}; list it in projects")));
            }
            Some(_) => {}
        }
    }
    Ok(out)
}

/// 이슈가 속한 프로젝트의 자리. ID 가 있으면 그 ID 로만 찾는다. 이름만 있으면 ID 없는 프로젝트가 먼저고, 없으면 그 이름이 하나뿐일 때만 잇는다.
fn project_of(projects: &Projects, issue: &Entry) -> HubResult<Option<usize>> {
    let at = |wanted: ProjectKey| projects.iter().position(|(key, _)| *key == wanted);
    if let Some(id) = &issue.project_id {
        return Ok(at(ProjectKey::Id(id.clone())));
    }
    let Some(name) = issue.project_name else { return Ok(None) };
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
        if last.is_some_and(|e| same_row(&e.payload, p)) {
            return Ok(ProjectSpec { id: held.id, change: Change::Unchanged, lost: false });
        }
        let star = match Given::of(p, "description") {
            Given::Null | Given::Value(_) => north_star(p, name),
            // 이름에서 온 의도는 새 이름을 따라가고, 적어 둔 설명은 생략했다고 지우지 않는다.
            Given::Missing if last.is_some_and(|e| e.payload["name"] == held.north_star) => name,
            Given::Missing => &held.north_star,
        };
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
            snapshot(tx, &spec, AGENT, Note::Text("imported"))?;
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

/// 전에 옮긴 이슈에 할 일.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sync {
    Created,
    /// 내보내기가 달라져 모든 칸을 맞춘다.
    Replaced,
    /// 내보내기는 그대로인데 생성 시각만 어긋나 있다. 허브에는 이 칸을 고치는 길이 없으므로 로컬 편집이 아니다.
    Redated,
    Unchanged,
}

/// 전에 옮긴 이슈를 새 내보내기에 맞춘다. 추적기에서 끝난 일도 담아야 하므로 상태 전이 규칙을 거치지 않는다.
/// 부모는 비워 두고 모두 맞춘 뒤에 잇는다. 부모와 자식이 뒤바뀌어도 도중에 순환이 생기지 않는다.
fn sync_issue(tx: &Connection, old: &Issue, new: &ImportIssue) -> HubResult<()> {
    required("title", &new.title)?;
    tx.execute(
        "UPDATE issues SET title=?2,goal=?3,status=?4,priority=?5,assignee=?6,spec_id=?7,parent_id=NULL,updated_at=?8,
         created_at=coalesce(?9,created_at) WHERE id=?1",
        params![
            old.id, new.title, new.goal, new.status, new.priority, new.assignee, new.spec_id,
            timestamp(new.updated_at.as_deref())?, new.created_at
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
type Comments<T> = HashMap<(IssueId, String), T>;

/// 저장된 댓글의 최신판.
struct Saved {
    payload: Value,
    /// 이벤트의 글과 원본의 본문이 같다. 다르면 댓글이 수정된 것이 아니라 기록이 손상된 것이다.
    intact: bool,
}

/// 옮긴 이슈들의 댓글을 한 번에 읽는다. 수정된 댓글은 뒤에 온 판이 남는다.
fn saved_comments(tx: &Connection, issues: &HashSet<IssueId>) -> HubResult<Comments<Saved>> {
    let events = stored(tx, COMMENT)?.into_iter().filter_map(|e| Some((e.issue_id.filter(|id| issues.contains(id))?, e)));
    Ok(events
        .map(|(issue, e)| {
            let intact = e.summary == field_or_empty(&e.payload, "body");
            ((issue, field_or_empty(&e.payload, "id").into()), Saved { payload: e.payload, intact })
        })
        .collect())
}

fn run(tx: &Connection, export: &Value, forced: Option<SpecId>, verify: bool) -> HubResult<Value> {
    let issues = export
        .as_array()
        .or_else(|| export["issues"].as_array())
        .ok_or_else(|| HubError::invalid("invalid export: issues array is required"))?;
    check_owner(tx, forced, None)?;
    let issues: Vec<Entry> = issues.iter().map(Entry::read).collect::<HubResult<_>>()?;
    let mut mismatches: Vec<String> = Vec::new();

    let projects = projects(export, &issues)?;
    let known = stored(tx, PROJECT)?;
    let mut specs = Vec::new();
    let (mut projects_imported, mut projects_updated) = (0, 0);
    if let Some(id) = forced {
        for (_, p) in &projects {
            if !known.iter().any(|e| e.spec_id == Some(id) && same_row(&e.payload, p)) {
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
                    if Given::of(p, "description") != Given::Missing {
                        compare(&mut mismatches, &what, &[("northStar", json!(north_star(p, name)), json!(spec.north_star))]);
                    }
                    id
                }
            };
            if !raw.iter().any(|e| e.spec_id == Some(id) && same_row(&e.payload, p)) {
                mismatches.push(format!("{what}: the original record is missing"));
            }
        }
    }

    // 이슈마다 마지막으로 옮긴 원본. 이것과 달라진 이슈만 내보내기에 맞춘다.
    let history = stored(tx, ISSUE)?;
    let last: HashMap<IssueId, &Event> = history.iter().filter_map(|e| Some((e.issue_id?, e))).collect();
    // 담당자를 적은 마지막 원본. 칸을 생략한 내보내기는 견줄 기준을 바꾸지 않는다.
    let named = history.iter().filter(|e| Given::of(&e.payload, "assignee") != Given::Missing);
    let named: HashMap<IssueId, &Event> = named.filter_map(|e| Some((e.issue_id?, e))).collect();
    let mut seen = HashSet::new();
    let mut targets = Vec::new();
    let (mut issues_imported, mut issues_updated) = (0, 0);
    for i in &issues {
        let key = &i.key;
        if !seen.insert(key) {
            return Err(HubError::invalid(format!("invalid export: {key} appears twice")));
        }
        let spec_id = match forced {
            Some(id) => Some(id),
            None => project_of(&projects, i)?.map(|at| specs[at]),
        };
        if spec_id.is_none() && i.project_id.is_some() {
            return Err(HubError::invalid(format!("invalid export: the project of {key} is missing")));
        }
        let mut new = ImportIssue {
            external_ref: external_ref(key),
            title: field(i.raw, "title")?.into(),
            goal: field_or_empty(i.raw, "description").into(),
            status: status(&i.raw["state"]),
            priority: priority(&i.raw["priority"]),
            assignee: i.assignee.or_keep(""),
            spec_id,
            created_at: i.created_at.clone(),
            updated_at: i.updated_at.clone(),
        };
        let (issue, created) = import_issue(tx, &new)?;
        // 표에 자리가 없는 라벨 같은 값도 잃지 않는다. 댓글은 따로 남긴다.
        let mut raw = i.raw.clone();
        raw.as_object_mut().map(|fields| fields.remove("comments"));
        // 생략한 담당자는 바뀐 것이 아니다.
        let same_assignee = i.assignee == Given::Missing
            || named.get(&issue.id).is_some_and(|e| assignee(&e.payload, key).is_ok_and(|before| before == i.assignee));
        let sync = if created {
            Sync::Created
        } else if !same_assignee || last.get(&issue.id).is_none_or(|e| !same_issue(&e.payload, &raw) || e.spec_id != spec_id) {
            Sync::Replaced
        } else if new.created_at.as_ref().is_some_and(|time| *time != issue.created_at) {
            Sync::Redated
        } else {
            Sync::Unchanged
        };
        match sync {
            Sync::Created => issues_imported += 1,
            Sync::Replaced => {
                issues_updated += 1;
                // 원본의 담당자가 그대로면 허브에서 고친 담당자를 남긴다. 검증을 부르면 아래에서 그 차이를 알린다.
                new.assignee = if same_assignee { issue.assignee.clone() } else { i.assignee.or_keep(&issue.assignee) };
                sync_issue(tx, &issue, &new)?;
            }
            Sync::Redated => {
                issues_updated += 1;
                tx.execute("UPDATE issues SET created_at=?2 WHERE id=?1", params![issue.id, new.created_at])?;
            }
            Sync::Unchanged => {}
        }
        if sync != Sync::Unchanged {
            log(tx, Some(issue.id), spec_id, AGENT, ISSUE, &new.title, raw)?;
        }
        targets.push((i, issue.id, new, sync));
    }

    let imported: HashSet<IssueId> = targets.iter().map(|(_, id, _, _)| *id).collect();
    let before = saved_comments(tx, &imported)?;
    let (mut comments_seen, mut comments_imported) = (0, 0);
    let mut expected = Comments::new();
    for (i, id, new, sync) in &targets {
        let key = &i.key;
        let parent = match &i.parent {
            None => None,
            Some(p) => {
                let missing = || HubError::invalid(format!("invalid export: {p}, the parent of {key}, is missing"));
                Some(issue_by_ref(tx, &external_ref(p))?.ok_or_else(missing)?.id)
            }
        };
        if matches!(sync, Sync::Created | Sync::Replaced) && parent.is_some() {
            set_parent(tx, *id, parent)?;
        }
        if verify {
            let now = issue(tx, *id)?;
            // 위에서 고른 명세를 믿지 않고, 외부 ID 에 이어진 명세와 견준다.
            let own = match i.project_id.as_ref().filter(|_| forced.is_none()) {
                Some(id) => mapped(tx, &ProjectKey::Id(id.clone()))?,
                None => new.spec_id,
            };
            let mut fields = vec![
                ("title", json!(new.title), json!(now.title)),
                ("goal", json!(new.goal), json!(now.goal)),
                ("status", json!(new.status), json!(now.status)),
                ("priority", json!(new.priority), json!(now.priority)),
                ("specId", json!(own), json!(now.spec_id)),
                ("parentId", json!(parent), json!(now.parent_id)),
            ];
            // 생략한 칸은 견줄 원본이 없다. `updatedAt` 은 허브에서 고쳐도 바뀌므로 견주지 않는다.
            if i.assignee != Given::Missing {
                fields.push(("assignee", json!(i.assignee.or_keep("")), json!(now.assignee)));
            }
            if let Some(time) = &i.created_at {
                fields.push(("createdAt", json!(time), json!(now.created_at)));
            }
            compare(&mut mismatches, &format!("issue {key}"), &fields);
        }
        for c in array(i.raw, "comments")? {
            comments_seen += 1;
            let payload = comment(c)?;
            let created_at = time(c, "createdAt", &format!("comment on {key}"))?;
            let slot = (*id, field(&payload, "id")?.to_owned());
            if expected.contains_key(&slot) {
                // 한 내보내기에 같은 ID 가 둘이면 첫 댓글만 쓴다. 둘 다 쓰면 부를 때마다 서로를 고친 판이 쌓인다.
                if verify {
                    mismatches.push(format!("duplicate comment on {key}"));
                }
                continue;
            }
            let write = match before.get(&slot) {
                None => true,
                Some(saved) if same_row(&saved.payload, &payload) => false,
                // 검증은 손상된 기록을 새 판으로 덮지 않고 아래에서 알린다.
                Some(saved) => saved.intact || !verify,
            };
            if write {
                let event = NewEvent {
                    agent: actor_of(c).into(),
                    kind: COMMENT.into(),
                    summary: field_or_empty(c, "body").into(),
                    issue_id: Some(*id),
                    spec_id: new.spec_id,
                    payload: payload.clone(),
                    created_at,
                };
                insert_event(tx, &event)?;
                comments_imported += 1;
            }
            expected.insert(slot, payload);
        }
    }
    if verify {
        let actual = saved_comments(tx, &imported)?;
        let extra = actual.keys().filter(|key| !expected.contains_key(key)).map(|(id, c)| format!("unexpected comment {c} on {id}"));
        let wrong = expected.iter().filter(|(key, want)| !actual.get(key).is_some_and(|saved| same_row(&saved.payload, want)));
        let wrong = wrong.map(|((id, c), _)| format!("comment {c} on {id}"));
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
