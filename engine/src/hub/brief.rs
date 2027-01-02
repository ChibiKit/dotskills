//! 이슈 하나의 권위 있는 지시를 담는다. 해시는 줄이기 전의 전체 내용으로 계산한다.
//!
//! 예산은 덧붙는 내용을 덜어 낼 때만 쓴다. 목표·소유 경로·제약·불변 조건·최근 체크포인트는 예산을 넘어도 그대로 내보낸다.
use super::budget::{Budget, BudgetRequest};
use super::checkpoint;
use super::settings::{ContextWindow, Ratio, Settings};
use super::sql::*;
use super::store::HubStore;
use super::types::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const AUTHORITY: &str = "HUB-OVER-SUMMARY";
const HEADER: &str = "[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict";
/// 말로만 정한 것은 압축에서 사라진다.
const GUARD: &str = "If a decision or rule changed in chat, record it now: `dotskills hub spec revise`, `dotskills hub issue add-constraint` or `dotskills hub checkpoint --note`.";
const CHECKPOINT: &str = "latestCheckpoint";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BriefFormat {
    Compact,
    Json,
}

/// 어느 이슈의 브리프인가.
#[derive(Debug, Clone, Copy)]
pub enum BriefTarget<'a> {
    Issue(IssueId),
    /// 이 에이전트가 맡았거나 경로를 잡은 이슈 가운데 가장 급한 것.
    Agent(&'a str),
    /// 진행 중인 이슈 가운데 가장 급한 것.
    Active,
}

#[must_use]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefView {
    pub issue_id: IssueId,
    pub brief_hash: String,
    pub budget_mode: &'static str,
    /// 컨텍스트 크기를 모르면 없다.
    pub budget_tokens: Option<usize>,
    pub context_window: Option<ContextWindow>,
    pub budget_ratio: Option<Ratio>,
    pub truncated: bool,
    pub dropped_sections: Vec<&'static str>,
    pub token_count: usize,
    pub authority: &'static str,
    pub compact: String,
    pub structured: Map<String, Value>,
}

impl HubStore {
    pub fn brief(&self, target: BriefTarget<'_>, request: &BudgetRequest, format: BriefFormat) -> HubResult<String> {
        let budget = request.resolve(&Settings::beside(self.path()));
        self.read(|conn| Ok(compile(conn, resolve(conn, target)?, &budget, request.strict, format)?.render()))
    }

    /// 화면이 보여 줄 브리프. `compact` 는 에이전트가 받는 글과 글자까지 같다.
    pub fn brief_view(&self, id: IssueId, request: &BudgetRequest) -> HubResult<BriefView> {
        let budget = request.resolve(&Settings::beside(self.path()));
        let brief = self.read(|conn| compile(conn, id, &budget, request.strict, BriefFormat::Compact))?;
        Ok(BriefView {
            issue_id: id,
            budget_mode: budget.mode(),
            budget_tokens: budget.tokens(),
            context_window: budget.window(),
            budget_ratio: budget.ratio().cloned(),
            truncated: brief.doc["truncated"] == true,
            token_count: brief.estimate,
            authority: AUTHORITY,
            compact: brief.render(),
            brief_hash: brief.hash,
            dropped_sections: brief.dropped,
            structured: brief.doc,
        })
    }
}

pub(super) fn resolve(conn: &Connection, target: BriefTarget<'_>) -> HubResult<IssueId> {
    match target {
        BriefTarget::Issue(id) => Ok(id),
        BriefTarget::Agent(agent) => select(conn, Some(agent)),
        BriefTarget::Active => select(conn, None),
    }
}

fn select(conn: &Connection, agent: Option<&str>) -> HubResult<IssueId> {
    let sql = "SELECT id FROM issues i WHERE (status IN ('InProgress','R1Fix','R1Review','Todo') AND
        (assignee=?1 OR EXISTS(SELECT 1 FROM claims WHERE issue_id=i.id AND active=1 AND agent=?1)))
        OR (?1 IS NULL AND status IN ('InProgress','R1Fix'))
        ORDER BY CASE status WHEN 'InProgress' THEN 0 WHEN 'R1Fix' THEN 1 WHEN 'R1Review' THEN 2 ELSE 3 END,
        priority,updated_at DESC,rowid LIMIT 1";
    let found = conn.query_row(sql, [agent], |r| r.get(0)).optional()?;
    found.ok_or_else(|| HubError::not_found("active issue for", agent.unwrap_or("any agent")))
}

/// 모델의 JSON 에서 지시가 아닌 필드를 뺀다.
fn without(model: impl serde::Serialize, drop: &[&str]) -> Value {
    let mut value = json!(model);
    if let Some(fields) = value.as_object_mut() {
        fields.retain(|key, _| !drop.contains(&key.as_str()));
    }
    value
}

/// 개정 기록에 남은 명세 한 판.
#[derive(Deserialize)]
struct Version {
    spec: Spec,
    nodes: Vec<Node>,
}

/// 마지막으로 승인된 판. 그 뒤에 고친 내용은 다시 승인될 때까지 에이전트에게 보이지 않는다.
/// 체크 표시와 대체 여부는 명세의 글이 아니라 진행 상황이므로 지금 값을 쓴다.
fn approved(conn: &Connection, id: SpecId) -> HubResult<Option<Version>> {
    if spec(conn, id)?.status == SpecStatus::Archived {
        return Ok(None);
    }
    let sql = "SELECT snapshot_json FROM spec_revisions WHERE spec_id=?1
        AND json_extract(snapshot_json,'$.spec.status')='approved' ORDER BY id DESC LIMIT 1";
    let found: Option<Version> = conn.query_row(sql, [id], |r| from_text(r, "snapshot_json")).optional()?;
    let Some(mut version) = found else { return Ok(None) };
    for live in nodes_of_spec(conn, id)? {
        if let Some(node) = version.nodes.iter_mut().find(|n| n.id == live.id) {
            (node.checked, node.superseded) = (live.checked, live.superseded);
        }
    }
    Ok(Some(version))
}

fn snapshot(conn: &Connection, issue: &Issue) -> HubResult<Map<String, Value>> {
    const AUDIT: &[&str] = &["createdBy", "createdAt", "updatedAt", "superseded", "supersededBy"];
    let mut nodes = nodes_of_issue(conn, issue.id)?;
    let mut linked = None;
    if let Some(id) = issue.spec_id {
        linked = Some(match approved(conn, id)? {
            Some(version) => {
                nodes.extend(version.nodes.into_iter().filter(|n| n.issue_id.is_none()));
                without(version.spec, AUDIT)
            }
            // 빠진 사실을 숨기지 않는다.
            None => json!({ "id": id, "approved": false }),
        });
    }
    let nodes: Vec<Value> = nodes.iter().filter(|n| !n.superseded).map(|n| without(n, AUDIT)).collect();
    let claims = claims(conn, Some(issue.id), true)?;
    let owns: BTreeSet<(&str, &str)> = claims
        .iter()
        .filter(|c| c.mode == ClaimMode::Own)
        .map(|c| (c.agent.as_str(), c.pattern.as_str()))
        .collect();
    let owns: Vec<Value> = owns.into_iter().map(|(agent, pattern)| json!({ "agent": agent, "pattern": pattern })).collect();
    Ok(Map::from_iter([
        ("issue".into(), without(issue, AUDIT)),
        ("spec".into(), json!(linked)),
        ("nodes".into(), json!(nodes)),
        ("active_owns".into(), json!(owns)),
    ]))
}

/// serde_json 의 객체는 키 순서로 정렬되고 배열은 모두 정해진 순서라서, 내용이 같으면 해시도 같다.
fn hash(snapshot: &Map<String, Value>) -> String {
    format!("{:x}", Sha256::digest(text(snapshot)))
}

/// 브리프의 해시로 읽을 수 있는 글인가.
#[must_use]
pub(super) fn is_hash(text: &str) -> bool {
    text.len() == 2 * <Sha256 as Digest>::output_size() && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn current_hash(conn: &Connection, issue: &Issue) -> HubResult<String> {
    Ok(hash(&snapshot(conn, issue)?))
}

/// 검수한 내용의 해시. 브리프에서 진행 상황(상태·담당·우선순위·잡은 경로·체크 표시·명세의 판 번호)과 이름표를 뺐다.
/// 상태를 옮기기만 해도 바뀌는 브리프 해시로는 검수 뒤에 내용이 바뀌었는지 알 수 없다.
/// 뺄 것만 적으므로 새 필드는 저절로 내용에 든다.
pub(super) fn scope_hash(conn: &Connection, issue: &Issue) -> HubResult<String> {
    let mut scope = snapshot(conn, issue)?;
    scope.remove("active_owns");
    let mut strip = |section: &str, progress: &[&str]| match scope.get_mut(section) {
        Some(Value::Object(fields)) => fields.retain(|key, _| !progress.contains(&key.as_str())),
        Some(Value::Array(items)) => items.iter_mut().filter_map(Value::as_object_mut).for_each(|item| item.retain(|key, _| !progress.contains(&key.as_str()))),
        _ => {}
    };
    strip("issue", &["status", "assignee", "priority", "parentId", "externalRef"]);
    strip("spec", &["status", "version"]);
    strip("nodes", &["checked"]);
    Ok(hash(&scope))
}

/// `expected` 가 지금의 브리프와 다르면 `STALE_BRIEF`. 쓰기와 같은 트랜잭션에서 부른다.
pub(super) fn guard(conn: &Connection, id: IssueId, expected: Option<&str>) -> HubResult<()> {
    let Some(expected) = expected else { return Ok(()) };
    let current = current_hash(conn, &issue(conn, id)?)?;
    if current == expected { Ok(()) } else { Err(HubError::StaleBrief { current }) }
}

struct Brief {
    doc: Map<String, Value>,
    hash: String,
    format: BriefFormat,
    /// `render` 결과의 어림 토큰 수.
    estimate: usize,
    dropped: Vec<&'static str>,
}

impl Brief {
    fn render(&self) -> String {
        match self.format {
            BriefFormat::Json => text(&self.doc),
            BriefFormat::Compact => {
                let mut body = self.doc.clone();
                body.retain(|key, _| key != "authority" && key != "brief_hash");
                // JSON 한 줄로 적어 메모 속 줄바꿈이 다른 지시처럼 보이지 않게 한다.
                let checkpoint = body.remove(CHECKPOINT).map(|c| format!("Latest Checkpoint:\n{}\n", text(&c))).unwrap_or_default();
                format!("{HEADER}\nbrief_hash: {}\n{GUARD}\n{checkpoint}{}", self.hash, text(&body))
            }
        }
    }

    /// 머리에 적힌 예산을 바꾼다.
    fn set_budget(&mut self, budget: &Budget) {
        self.doc.insert("budget_mode".into(), json!(budget.mode()));
        self.doc.insert("budget_tokens".into(), json!(budget.tokens()));
        self.doc.insert("context_window".into(), json!(budget.window()));
        self.doc.insert("budget_ratio".into(), json!(budget.ratio()));
    }

    /// 지금 남은 내용을 그대로 담는 가장 작은 예산. 예산이 커지면 그 숫자도 길어지므로 다시 적어 보고 잰다.
    /// 숫자 하나에 글자가 하나씩 느는 만큼보다 예산이 빨리 늘어 반드시 멈추고, 그보다 큰 예산도 모두 통과한다.
    #[must_use]
    fn minimum(&self, budget: &Budget) -> usize {
        let mut tried = Self { doc: self.doc.clone(), hash: self.hash.clone(), format: self.format, estimate: self.estimate, dropped: Vec::new() };
        let mut tokens = self.estimate;
        loop {
            let needed = budget.retries(tokens).map(|budget| {
                tried.set_budget(&budget);
                tried.measure();
                tried.estimate
            });
            match needed.max() {
                Some(needed) if needed > tokens => tokens = needed,
                _ => return tokens,
            }
        }
    }

    /// 추정치 자신의 글자 수까지 들어가도록 값이 멈출 때까지 다시 잰다.
    fn measure(&mut self) {
        loop {
            self.estimate = self.render().len().div_ceil(4);
            if self.doc.insert("estimated_tokens".into(), json!(self.estimate)) == Some(json!(self.estimate)) {
                return;
            }
        }
    }

    fn nodes(&mut self) -> Option<&mut Vec<Value>> {
        self.doc.get_mut("nodes")?.as_array_mut()
    }

    fn issue(&mut self) -> Option<&mut Map<String, Value>> {
        self.doc.get_mut("issue")?.as_object_mut()
    }

    fn drop_nodes(&mut self, rank: Rank) -> bool {
        let Some(nodes) = self.nodes() else { return false };
        let before = nodes.len();
        nodes.retain(|n| Rank::of(n) != rank);
        nodes.len() != before
    }

    /// 지시를 지키는 데 꼭 필요한 필드만 남긴다.
    fn drop_details(&mut self) -> bool {
        let before = self.doc.clone();
        if let Some(issue) = self.issue() {
            issue.retain(|k, _| matches!(k.as_str(), "id" | "title" | "goal" | "status" | "priority" | "owns" | "verifyCmd"));
        }
        for node in self.nodes().into_iter().flatten().filter_map(Value::as_object_mut) {
            node.retain(|k, _| matches!(k.as_str(), "id" | "kind" | "title" | "body" | "immutable"));
        }
        self.doc != before
    }

    /// 덜어 낸 것이 있으면 기록하고 다시 잰다. 비어 있던 묶음은 덜어 낸 것이 아니다.
    fn drop_section(&mut self, section: &'static str) {
        let filled = |v: &Value| !v.is_null() && v.as_array().is_none_or(|items| !items.is_empty());
        let take = |fields: &mut Map<String, Value>| fields.get(section).is_some_and(filled) && fields.remove(section).is_some();
        let dropped = match section {
            "other_nodes" => self.drop_nodes(Rank::Other),
            "spec_nodes" => self.drop_nodes(Rank::Plan),
            "checks" => self.drop_nodes(Rank::OpenCheck),
            "reads" | "needs" | "fails" => self.issue().is_some_and(take),
            "details" => self.drop_details(),
            _ => take(&mut self.doc),
        };
        if dropped {
            self.dropped.push(section);
            self.doc.insert("truncated".into(), json!(true));
            self.doc.insert("dropped_sections".into(), json!(self.dropped));
            self.measure();
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Rank {
    /// 절대 버리지 않는다.
    Rule,
    OpenCheck,
    Plan,
    Other,
}

impl Rank {
    fn of(node: &Value) -> Self {
        match node["kind"].as_str() {
            Some("Constraint" | "Invariant") => Self::Rule,
            Some("AcceptanceCheck") if node["checked"] == false => Self::OpenCheck,
            Some("Goal" | "Requirement" | "Decision") => Self::Plan,
            _ => Self::Other,
        }
    }
}

/// 없어도 일을 할 수 있는 것. 컨텍스트 크기를 모르면 모두 뺀다.
const EXTRAS: &[&str] = &["events", "artifacts", "other_nodes", "stamps", "claims"];
/// 그다음 덜 중요한 것부터. 묶음을 통째로 빼고 문장 중간에서 자르지 않는다.
/// 목표·소유 경로·제약·불변 조건·최근 체크포인트는 어느 목록에도 없다.
const CONTEXT: &[&str] = &["spec_nodes", "spec", "checks", "reads", "needs", "fails", "details"];

fn compile(conn: &Connection, id: IssueId, budget: &Budget, strict: bool, format: BriefFormat) -> HubResult<Brief> {
    let limits = Settings::of(conn);
    let issue = issue(conn, id)?;
    let mut doc = snapshot(conn, &issue)?;
    let hash = hash(&doc);
    let claims: Vec<Value> = claims(conn, Some(id), true)?
        .iter()
        .map(|c| json!({ "agent": c.agent, "pattern": c.pattern, "mode": c.mode }))
        .collect();
    let stamps: Vec<Value> = stamps(conn, id)?
        .iter()
        .rev()
        .take(limits.brief_stamps())
        .map(|s| {
            json!({ "stage": s.stage, "commitSha": s.commit_sha, "reviewerModel": s.reviewer_model,
                "verdict": s.verdict, "testSummary": s.test_summary })
        })
        .collect();
    let events: Vec<Value> = all(
        conn,
        "SELECT * FROM events WHERE (issue_id=?1 AND kind<>'checkpoint') OR (issue_id IS NULL AND spec_id=?2) ORDER BY seq DESC LIMIT ?3",
        params![id, issue.spec_id, limits.brief_events()],
        event_row,
    )?
    .iter()
    .map(|e| json!({ "seq": e.seq, "agent": e.agent, "kind": e.kind, "summary": e.summary }))
    .collect();
    let artifacts: Vec<Value> = all(
        conn,
        "SELECT * FROM artifacts WHERE issue_id=?1 OR (issue_id IS NULL AND spec_id=?2) ORDER BY rowid DESC LIMIT ?3",
        params![id, issue.spec_id, limits.brief_artifacts()],
        artifact_row,
    )?
    .iter()
    .map(|a| json!({ "id": a.id, "title": a.title, "mimeType": a.mime_type, "sha256": a.sha256 }))
    .collect();
    doc.extend([
        ("brief_hash".into(), json!(hash)),
        ("authority".into(), json!(AUTHORITY)),
        ("estimated_tokens".into(), json!(0)),
        ("truncated".into(), json!(false)),
        ("dropped_sections".into(), json!([])),
        ("claims".into(), json!(claims)),
        ("stamps".into(), json!(stamps)),
        ("events".into(), json!(events)),
        ("artifacts".into(), json!(artifacts)),
    ]);
    if let Some(checkpoint) = checkpoint::latest(conn, id)? {
        doc.insert(CHECKPOINT.into(), checkpoint);
    }
    let mut brief = Brief { doc, hash, format, estimate: 0, dropped: Vec::new() };
    brief.set_budget(budget);
    brief.measure();
    let Some(limit) = budget.tokens() else {
        EXTRAS.iter().for_each(|section| brief.drop_section(section));
        return Ok(brief);
    };
    // 덜어 낸 목록도 자리를 차지하므로 다 덜어 낸 것이 언제나 가장 작지는 않다.
    let mut minimum = usize::MAX;
    for section in EXTRAS.iter().chain(CONTEXT) {
        if brief.estimate <= limit {
            return Ok(brief);
        }
        if strict {
            minimum = minimum.min(brief.minimum(budget));
        }
        brief.drop_section(section);
    }
    if brief.estimate > limit {
        if strict {
            return Err(HubError::BudgetTooSmall { minimum_tokens: minimum.min(brief.minimum(budget)), brief_hash: brief.hash });
        }
        brief.doc.insert("truncated".into(), json!(true));
        brief.measure();
    }
    Ok(brief)
}
