//! 비슷한 명세 찾기, 규칙 충돌 판정, 명세 개정과 승인. 모두 오프라인이고 같은 입력에 같은 답을 낸다.
use super::lexicon::{related, title_phrase, words, Lexicon, Statement};
use super::settings::Settings;
use super::sql::*;
use super::store::*;
use super::types::*;
use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

input! {
    ProposeSpec {
        title: String,
        north_star: String,
        #[serde(default)] nodes: Vec<NodeDraft>,
        #[serde(default)] created_by: String,
        /// 비슷한 명세가 있어도 새로 만든다.
        #[serde(default)] force_new: bool,
    }
    NodeDraft { kind: NodeKind, title: String, body: String, #[serde(default)] priority: NodePriority }
    #[derive(Default)]
    ReviseSpec {
        title: Option<String>,
        north_star: Option<String>,
        note: String,
        #[serde(default)] author: String,
        #[serde(default)] add_nodes: Vec<NodeDraft>,
        #[serde(default)] update_nodes: Vec<NodeEdit>,
    }
    ResolveConflict {
        action: ResolutionAction,
        note: String,
        /// `amend` 에만 쓴다. 충돌을 일으킨 North Star 나 노드 본문을 대신할 글.
        amended_text: Option<String>,
        #[serde(default)] author: String,
    }
    NodeEdit {
        id: NodeId,
        title: Option<String>,
        body: Option<String>,
        priority: Option<NodePriority>,
        checked: Option<bool>,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposeAction {
    Created,
    /// 만들지 않았다. 기존 명세를 고치거나 `force_new` 로 다시 부른다.
    SimilarFound,
    /// 초안으로 만들었지만 충돌을 풀기 전에는 승인할 수 없다.
    ConflictDetected,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarSpec {
    pub spec_id: SpecId,
    pub title: String,
    /// 짧은 쪽 핵심어 가운데 겹친 비율(0~1). 순서는 검색 순위를 따른다.
    pub score: f64,
    pub diff_summary: String,
    /// `diff_summary` 를 이루는 핵심어.
    pub shared: Vec<String>,
    pub only_proposed: Vec<String>,
    pub only_existing: Vec<String>,
}

#[must_use]
#[derive(Debug, Clone, Serialize)]
pub struct ProposeSpecResult {
    pub action: ProposeAction,
    pub spec: Option<Spec>,
    pub similar: Vec<SimilarSpec>,
    pub conflicts: Vec<Conflict>,
}

#[must_use]
#[derive(Debug, Clone, Serialize)]
pub struct ReviseSpecResult {
    pub spec: Spec,
    pub revision: SpecRevision,
    /// 이번 개정에서 새로 찾은 충돌.
    pub conflicts: Vec<Conflict>,
}

/// 충돌을 푸는 방법. 고쳐 쓴 글은 `Amend` 에만 있고 비어 있을 수 없다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolution<'a> {
    Supersede,
    KeepExisting,
    Amend(AmendedText<'a>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AmendedText<'a>(&'a str);

impl<'a> Resolution<'a> {
    pub fn new(action: ResolutionAction, amended_text: Option<&'a str>) -> HubResult<Self> {
        match (action, amended_text.map(str::trim)) {
            (ResolutionAction::Supersede, None) => Ok(Self::Supersede),
            (ResolutionAction::KeepExisting, None) => Ok(Self::KeepExisting),
            (ResolutionAction::Amend, Some(text)) if !text.is_empty() => Ok(Self::Amend(AmendedText(text))),
            (ResolutionAction::Amend, _) => Err(HubError::invalid("amend needs amendedText, the new proposal text")),
            (ResolutionAction::Supersede | ResolutionAction::KeepExisting, Some(_)) => {
                Err(HubError::invalid(format!("amendedText goes with amend, not {action}")))
            }
        }
    }

    fn action(self) -> ResolutionAction {
        match self {
            Self::Supersede => ResolutionAction::Supersede,
            Self::KeepExisting => ResolutionAction::KeepExisting,
            Self::Amend(_) => ResolutionAction::Amend,
        }
    }
}

#[must_use]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveConflictResult {
    pub conflict: Conflict,
    pub superseded_node_id: Option<NodeId>,
}

impl HubStore {
    pub fn similar_specs(&self, title: &str, north_star: &str) -> HubResult<Vec<SimilarSpec>> {
        similar(&self.conn, title, north_star)
    }

    pub fn propose_spec(&mut self, new: &ProposeSpec) -> HubResult<ProposeSpecResult> {
        required("title", &new.title)?;
        required("northStar", &new.north_star)?;
        self.write(|tx| {
            let similar = similar(tx, &new.title, &new.north_star)?;
            let (rules, lexicon) = (active_rules(tx, None)?, Lexicon::new(&Settings::of(tx)));
            let clashes = std::iter::once(lexicon.of_spec(&new.title, &new.north_star))
                .chain(new.nodes.iter().map(|n| lexicon.rule(n.kind, &n.title, &n.body)))
                .any(|s| rules.iter().any(|rule| lexicon.contradiction(&s, &lexicon.of_node(rule)).is_some()));
            if !similar.is_empty() && !clashes && !new.force_new {
                let payload = json!({ "action": ProposeAction::SimilarFound, "similar": similar });
                log(tx, None, None, &new.created_by, "spec.proposed", &new.title, payload)?;
                let action = ProposeAction::SimilarFound;
                return Ok(ProposeSpecResult { action, spec: None, similar, conflicts: Vec::new() });
            }
            let by = new.created_by.clone();
            let header = NewSpec { title: new.title.clone(), north_star: new.north_star.clone(), created_by: by };
            let spec = insert_spec(tx, &header)?;
            for draft in &new.nodes {
                add_draft(tx, spec.id, draft, &new.created_by)?;
            }
            snapshot(tx, &spec, &new.created_by, Note::Text("proposed"))?;
            let action = if clashes { ProposeAction::ConflictDetected } else { ProposeAction::Created };
            let payload = json!({ "action": action });
            log(tx, None, Some(spec.id), &new.created_by, "spec.proposed", &spec.title, payload)?;
            let conflicts = detect_conflicts(tx, &spec, &new.created_by)?;
            Ok(ProposeSpecResult { action, spec: Some(spec), similar, conflicts })
        })
    }

    /// 논의 결과를 새 버전으로 남기고 충돌을 다시 찾는다.
    pub fn revise_spec(&mut self, id: SpecId, change: &ReviseSpec) -> HubResult<ReviseSpecResult> {
        self.write(|tx| revise(tx, id, change))
    }

    /// 제목·핵심 의도·상태를 고친다. 풀지 않은 규칙 충돌이 있으면 승인은 `open_rule_conflict` 로 막힌다.
    pub fn update_spec(&mut self, id: SpecId, patch: &SpecPatch) -> HubResult<Spec> {
        if patch.title.is_none() && patch.north_star.is_none() && patch.status.is_none() {
            return Err(HubError::invalid("nothing to change: give a title, northStar or status"));
        }
        self.write(|tx| {
            let mut spec = spec(tx, id)?;
            let before = (spec.title.clone(), spec.north_star.clone());
            set(&mut spec.title, patch.title.clone());
            set(&mut spec.north_star, patch.north_star.clone());
            let edited = before != (spec.title.clone(), spec.north_star.clone());
            let approving = patch.status == Some(SpecStatus::Approved);
            if edited && approving {
                // 거절하면 찾은 충돌만 남기고 글은 되돌려야 하는데, 그러면 충돌이 없는 글을 가리키게 된다.
                return Err(HubError::invalid("save the new title or northStar first, then approve"));
            }
            if edited {
                save_text(tx, &spec)?;
            }
            if edited || approving {
                // 노드를 하나씩 더해 생긴 충돌도 승인 전에 잡는다.
                detect_conflicts(tx, &spec, &patch.author)?;
            }
            let open = open_rule_conflicts(tx, id)?;
            if approving && !open.is_empty() {
                return Ok(Err(HubError::OpenRuleConflict { spec_id: id, conflict_ids: open }));
            }
            set(&mut spec.status, patch.status);
            if edited && spec.status == SpecStatus::Approved && !open.is_empty() {
                spec.status = SpecStatus::Review;
            }
            save_version(tx, &mut spec, &patch.author, Note::Text(&patch.note))?;
            let kind = if approving { "spec.approved" } else { "spec.updated" };
            let payload = json!({ "version": spec.version, "status": spec.status });
            log(tx, None, Some(id), &patch.author, kind, &spec.title, payload)?;
            Ok(Ok(spec))
        })?
    }

    pub fn get_conflict(&self, id: ConflictId) -> HubResult<Conflict> {
        conflict(&self.conn, id)
    }

    /// `spec_id` 는 충돌을 일으킨 쪽과 충돌한 쪽 모두에서 찾는다.
    pub fn list_conflicts(&self, spec_id: Option<SpecId>, status: Option<ConflictStatus>) -> HubResult<Vec<Conflict>> {
        let sql = "SELECT * FROM spec_conflicts WHERE (?1 IS NULL OR source_spec_id=?1 OR target_spec_id=?1)
            AND (?2 IS NULL OR status=?2) ORDER BY rowid";
        all(&self.conn, sql, params![spec_id, status], conflict_row)
    }

    /// 충돌을 닫고 이유를 남긴다. `Supersede` 는 기존 규칙을 대체된 것으로 표시하고 `Amend` 는 제안의 글을 바꾼다.
    pub fn resolve_conflict(
        &mut self,
        id: ConflictId,
        how: Resolution<'_>,
        note: &str,
        author: &str,
    ) -> HubResult<ResolveConflictResult> {
        required("note", note)?;
        self.write(|tx| {
            let found = conflict(tx, id)?;
            if found.status == ConflictStatus::Resolved {
                return Err(HubError::AlreadyResolved { id });
            }
            let action = how.action();
            tx.execute(
                "UPDATE spec_conflicts SET status='resolved',resolution_action=?2,resolution_note=?3,resolved_at=?4 WHERE id=?1",
                params![id, action, note, timestamp(None)?],
            )?;
            let superseded_node_id = match how {
                Resolution::Supersede => {
                    let node = found.target_node_id.ok_or_else(|| {
                        HubError::from(InputProblem::NoRuleToSupersede { id })
                    })?;
                    let at = later_than(&self::node(tx, node)?.updated_at)?;
                    let by = found.source_node_id.map_or_else(|| found.source_spec_id.to_string(), |id| id.to_string());
                    tx.execute(
                        "UPDATE nodes SET superseded=1,superseded_by=?3,updated_at=?2 WHERE id=?1",
                        params![node, at, by],
                    )?;
                    Some(node)
                }
                // 먼저 닫아 두어야 개정이 이 충돌 때문에 승인을 거두지 않는다.
                Resolution::Amend(text) => {
                    amend(tx, &found, text, note, author)?;
                    None
                }
                Resolution::KeepExisting => None,
            };
            let payload = json!({ "conflictId": id, "action": action, "note": note, "supersededNodeId": superseded_node_id });
            log(tx, None, Some(found.source_spec_id), author, "conflict.resolved", &found.summary, payload)?;
            Ok(ResolveConflictResult { conflict: conflict(tx, id)?, superseded_node_id })
        })
    }
}

pub(super) fn revise(tx: &Connection, id: SpecId, change: &ReviseSpec) -> HubResult<ReviseSpecResult> {
    required("note", &change.note)?;
    let mut spec = spec(tx, id)?;
    for edit in &change.update_nodes {
        let node = node(tx, edit.id)?;
        if node.spec_id != Some(id) {
            return Err(HubError::invalid(format!("{} does not belong to {id}", edit.id)));
        }
        let NodeEdit { id: _, title, body, priority, checked } = edit.clone();
        patch_node(tx, node, &NodePatch { title, body, priority, checked })?;
    }
    for draft in &change.add_nodes {
        add_draft(tx, id, draft, &change.author)?;
    }
    set(&mut spec.title, change.title.clone());
    set(&mut spec.north_star, change.north_star.clone());
    save_text(tx, &spec)?;
    let conflicts = detect_conflicts(tx, &spec, &change.author)?;
    // 승인된 뒤의 개정이 승인 게이트를 비켜 가지 못하게 검토로 되돌린다.
    if spec.status == SpecStatus::Approved && !open_rule_conflicts(tx, id)?.is_empty() {
        spec.status = SpecStatus::Review;
    }
    let revision = save_version(tx, &mut spec, &change.author, Note::Text(&change.note))?;
    let payload = json!({ "version": spec.version, "note": change.note });
    log(tx, None, Some(id), &change.author, "spec.revised", &spec.title, payload)?;
    Ok(ReviseSpecResult { spec, revision, conflicts })
}

/// 충돌을 일으킨 글을 `text` 로 바꿔 새 판으로 남긴다. 그래도 같은 규칙과 어긋나면 거절해 아무것도 바꾸지 않는다.
fn amend(tx: &Connection, found: &Conflict, AmendedText(text): AmendedText<'_>, note: &str, author: &str) -> HubResult<()> {
    let id = found.source_spec_id;
    let rule = found.target_node_id.map(|rule| node(tx, rule)).transpose()?.filter(|rule| !rule.superseded);
    let lexicon = Lexicon::new(&Settings::of(tx));
    let clashes = |source: &Statement| rule.as_ref().filter(|r| lexicon.contradiction(source, &lexicon.of_node(r)).is_some());
    let mut change = ReviseSpec { note: note.into(), author: author.into(), ..ReviseSpec::default() };
    match found.source_node_id {
        Some(node) => {
            change.update_nodes = vec![NodeEdit { id: node, title: None, body: Some(text.into()), priority: None, checked: None }];
        }
        None => {
            // 어긋난 노드를 지워도 이 칸은 빈다. 그때 멀쩡한 North Star 를 덮어쓰지 않는다.
            let now = spec(tx, id)?;
            if now.north_star != text && clashes(&lexicon.of_spec(&now.title, &now.north_star)).is_none() {
                return Err(InputProblem::NorthStarChanged { id: found.id }.into());
            }
            change.north_star = Some(text.into());
        }
    }
    let revised = revise(tx, id, &change)?.spec;
    let source = match found.source_node_id {
        Some(id) => lexicon.of_node(&node(tx, id)?),
        None => lexicon.of_spec(&revised.title, &revised.north_star),
    };
    match clashes(&source) {
        Some(rule) => Err(HubError::StillContradicts { id: found.id, rule: rule.id }),
        None => Ok(()),
    }
}

/// 노드 하나를 고친 것을 명세의 새 판으로 남기는 때.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Bump {
    IfApproved,
    /// 부른 쪽이 본 판(`Base`)을 밝혔다. 같은 판을 본 다음 편집을 거절하려면 승인 전에도 올려야 한다.
    Always,
}

/// 노드를 하나씩 고쳐도 개정과 같은 길을 지난다. 규칙 충돌을 다시 찾고, `bump` 에 따라 새 판으로 남긴다.
/// 충돌이 생기면 승인을 거두므로 에이전트는 앞서 승인된 판을 계속 본다.
pub(super) fn node_edited(tx: &Connection, node: &Node, agent: &str, change: NodeChange, bump: Bump) -> HubResult<()> {
    let Some(id) = node.spec_id else { return Ok(()) };
    let mut spec = spec(tx, id)?;
    detect_conflicts(tx, &spec, agent)?;
    let approved = spec.status == SpecStatus::Approved;
    if approved && !open_rule_conflicts(tx, id)?.is_empty() {
        spec.status = SpecStatus::Review;
    }
    if approved || bump == Bump::Always {
        save_version(tx, &mut spec, agent, Note::Node(NodeEdited { node_id: node.id, change }))?;
    }
    Ok(())
}

/// 판을 올리지 않고 고친 것을 새 판으로 남기고 그 판을 돌려준다.
pub(super) fn record_edits(tx: &Connection, id: SpecId) -> HubResult<i64> {
    let mut spec = spec(tx, id)?;
    save_version(tx, &mut spec, SYSTEM, Note::Text("recorded edits made without a base version"))?;
    Ok(spec.version)
}

fn add_draft(tx: &Connection, spec_id: SpecId, draft: &NodeDraft, by: &str) -> HubResult<Node> {
    insert_node(
        tx,
        &NewNode {
            kind: draft.kind,
            title: draft.title.clone(),
            body: draft.body.clone(),
            spec_id: Some(spec_id),
            issue_id: None,
            priority: draft.priority,
            checked: false,
            immutable: false,
            position: None,
            created_by: by.into(),
        },
    )
}

fn save_text(tx: &Connection, spec: &Spec) -> HubResult<()> {
    required("title", &spec.title)?;
    required("northStar", &spec.north_star)?;
    tx.execute("UPDATE specs SET title=?2,north_star=?3 WHERE id=?1", params![spec.id, spec.title, spec.north_star])?;
    Ok(())
}

fn save_version(tx: &Connection, spec: &mut Spec, author: &str, note: Note<'_>) -> HubResult<SpecRevision> {
    spec.version += 1;
    spec.updated_at = timestamp(None)?;
    tx.execute(
        "UPDATE specs SET status=?2,version=?3,updated_at=?4 WHERE id=?1",
        params![spec.id, spec.status, spec.version, spec.updated_at],
    )?;
    snapshot(tx, spec, author, note)
}

fn conflict(conn: &Connection, id: ConflictId) -> HubResult<Conflict> {
    one(conn, "SELECT * FROM spec_conflicts WHERE id=?1", "conflict", id, conflict_row)
}

fn conflict_row(r: &Row<'_>) -> rusqlite::Result<Conflict> {
    let summary: String = r.get("summary")?;
    Ok(Conflict {
        id: r.get("id")?,
        source_spec_id: r.get("source_spec_id")?,
        source_node_id: r.get("source_node_id")?,
        target_spec_id: r.get("target_spec_id")?,
        target_node_id: r.get("target_node_id")?,
        kind: r.get("kind")?,
        clash: RuleClash::parse(&summary),
        summary,
        score: r.get("score")?,
        status: r.get("status")?,
        resolution_action: r.get::<_, String>("resolution_action")?.parse().ok(),
        resolution_note: r.get("resolution_note")?,
        created_at: r.get("created_at")?,
        resolved_at: r.get("resolved_at")?,
    })
}

fn open_rule_conflicts(conn: &Connection, id: SpecId) -> HubResult<Vec<ConflictId>> {
    let sql = "SELECT id FROM spec_conflicts WHERE source_spec_id=?1 AND kind='rule_conflict' AND status='open' ORDER BY rowid";
    all(conn, sql, [id], |r| r.get(0))
}

/// 지금 지켜야 하는 다른 명세와 이슈의 규칙.
fn active_rules(conn: &Connection, except: Option<SpecId>) -> HubResult<Vec<Node>> {
    let sql = "SELECT n.* FROM nodes n LEFT JOIN specs s ON s.id=n.spec_id
        WHERE n.superseded=0 AND n.kind IN ('Invariant','NonGoal','Decision','Constraint')
        AND n.spec_id IS NOT coalesce(?1,'') AND (s.id IS NULL OR s.status<>'archived') ORDER BY n.rowid";
    all(conn, sql, [except], node_row)
}

/// 새로 찾은 규칙 충돌만 기록해 돌려준다. 같은 글로 이미 판단한 충돌은 다시 열지 않는다.
fn detect_conflicts(tx: &Connection, spec: &Spec, agent: &str) -> HubResult<Vec<Conflict>> {
    let (rules, lexicon) = (active_rules(tx, Some(spec.id))?, Lexicon::new(&Settings::of(tx)));
    let mut sources = vec![(None, lexicon.of_spec(&spec.title, &spec.north_star))];
    let nodes = nodes_of_spec(tx, spec.id)?;
    sources.extend(nodes.iter().filter(|n| !n.superseded).map(|n| (Some(n.id), lexicon.of_node(n))));
    let mut out = Vec::new();
    for (source, statement) in &sources {
        for rule in &rules {
            let target = lexicon.of_node(rule);
            let Some(score) = lexicon.contradiction(statement, &target) else { continue };
            let clash = RuleClash {
                source_text: statement.text.clone(),
                rule_kind: rule.kind,
                rule_id: rule.id,
                rule_text: target.text.clone(),
            };
            let summary = clash.to_string();
            let known: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM spec_conflicts WHERE source_spec_id=?1 AND source_node_id IS ?2
                 AND target_node_id=?3 AND kind='rule_conflict' AND (status='open' OR summary=?4))",
                params![spec.id, source, rule.id, summary],
                |r| r.get(0),
            )?;
            if known {
                continue;
            }
            let id = ConflictId::from_number(next_number(tx, ConflictId::PREFIX)?);
            let row = tx.query_row(
                "INSERT INTO spec_conflicts(id,source_spec_id,source_node_id,target_spec_id,target_node_id,kind,summary,score,created_at)
                 VALUES(?1,?2,?3,?4,?5,'rule_conflict',?6,?7,?8) RETURNING *",
                params![id, spec.id, source, rule.spec_id, rule.id, summary, score, timestamp(None)?],
                conflict_row,
            )?;
            log(tx, None, Some(spec.id), agent, "conflict.detected", &summary, json!({ "conflictId": id }))?;
            out.push(row);
        }
    }
    Ok(out)
}

/// 두 글자 낱말로 찾은 후보 가운데 견줄 명세의 수. 두 글자는 흔해서 많이 맞은 것부터 이만큼만 본다.
const SHORT_WORD_CANDIDATES: u32 = 50;
/// 여러 순위를 합칠 때 1등의 몫을 눌러 주는 값(Reciprocal Rank Fusion 의 통상값).
const RANK_DAMPING: f64 = 60.0;

/// FTS5 문자열. 안에 든 글자는 문법으로 읽히지 않는다.
fn phrase(text: &str) -> String {
    format!("\"{}\"", text.replace('"', "\"\""))
}

/// 세 길로 찾은 후보 명세. 낱말의 앞부분, 세 글자 조각, 두 글자 한글·한자 낱말 순이고 길마다 순위가 있다.
///
/// 문서가 몇 개뿐이면 BM25 값이 0 에 붙어 기준으로 쓸 수 없으므로 순위만 합친다.
fn candidates(conn: &Connection, wanted: &BTreeSet<String>, runs: &BTreeSet<String>) -> HubResult<Vec<SpecId>> {
    // 어미가 달라진 한글 낱말도 찾도록 끝 글자를 떼고 앞부분으로 찾는다.
    let stem = |w: &String| match w.chars().count() {
        n if n > 2 && !w.is_ascii() => w.chars().take(n - 1).collect(),
        _ => w.clone(),
    };
    let prefixes: Vec<String> = wanted.iter().map(|w| format!("{}*", phrase(&stem(w)))).collect();
    let runs: Vec<Vec<char>> = runs.iter().map(|run| run.chars().collect()).collect();
    let pieces: BTreeSet<String> = runs.iter().flat_map(|run| run.windows(3)).map(|piece| phrase(&String::from_iter(piece))).collect();
    // trigram 색인은 세 글자보다 짧은 말을 찾지 못한다.
    let short: Vec<String> = runs.iter().filter(|run| run.len() == 2).map(String::from_iter).collect();

    let matched = |table: &str, terms: Vec<String>| -> HubResult<Vec<SpecId>> {
        if terms.is_empty() {
            return Ok(Vec::new());
        }
        let sql = format!(
            "SELECT f.spec_id,bm25({table}) AS rank FROM {table} f JOIN specs s ON s.id=f.spec_id
             WHERE {table} MATCH ?1 AND s.status<>'archived' ORDER BY rank,f.rowid"
        );
        all(conn, &sql, [terms.join(" OR ")], |r| r.get(0))
    };
    let by_short_word = if short.is_empty() {
        Vec::new()
    } else {
        let sql = "SELECT f.spec_id FROM hub_fts_trigram f JOIN specs s ON s.id=f.spec_id
            JOIN json_each(?1) k ON instr(f.title||' '||f.body,k.value)>0 WHERE s.status<>'archived'
            GROUP BY f.spec_id ORDER BY count(DISTINCT k.value) DESC,s.rowid LIMIT ?2";
        all(conn, sql, params![json!(short).to_string(), SHORT_WORD_CANDIDATES], |r| r.get(0))?
    };
    let mut scores: BTreeMap<SpecId, f64> = BTreeMap::new();
    for mut ranked in [matched("hub_fts", prefixes)?, matched("hub_fts_trigram", pieces.into_iter().collect())?, by_short_word] {
        let mut seen = BTreeSet::new();
        ranked.retain(|id| seen.insert(*id));
        for (position, id) in ranked.into_iter().enumerate() {
            *scores.entry(id).or_default() += 1.0 / (RANK_DAMPING + position as f64);
        }
    }
    let mut order: Vec<(SpecId, f64)> = scores.into_iter().collect();
    // 안정 정렬이라 점수가 같으면 번호 순이다.
    order.sort_by(|a, b| b.1.total_cmp(&a.1));
    Ok(order.into_iter().map(|(id, _)| id).collect())
}

/// 대소문자·빈칸·문장 부호만 다른 글. 낱말이 하나도 없는 글은 글자 그대로 견준다.
fn same_text(a: &str, b: &str) -> bool {
    let (one, other) = (words(a), words(b));
    if one.is_empty() && other.is_empty() { a.trim() == b.trim() } else { one == other }
}

/// 글이나 제목이 같은 명세, 검색이 고른 명세, 나머지 명세 순으로 견주어 말이 실제로 겹치는 것.
///
/// 색인은 순위에만 쓴다. 질의보다 짧은 기존 제목(`모바일결제` 안의 `결제`), 나누면 사라지는 말(`お知らせ`), 분해형(NFD)으로 저장한 글은 색인으로 찾지 못하므로
/// 나머지 명세도 모두 견준다. 그래서 이미 있는 파일의 색인을 다시 만들지 않아도 된다.
/// shortcut: 명세의 수만큼 견준다. 수천 건에서 제안이 느려지면 정규화한 글과 짧은 낱말의 색인을 스키마 3 으로 더한다.
fn similar(conn: &Connection, title: &str, north_star: &str) -> HubResult<Vec<SimilarSpec>> {
    let limits = Settings::of(conn);
    let lexicon = Lexicon::new(&limits);
    let wanted = lexicon.keywords(&format!("{title} {north_star}"));
    let mut left: Vec<Spec> = all(conn, "SELECT * FROM specs WHERE status<>'archived' ORDER BY rowid", [], spec_row)?;
    let ranked = if wanted.is_empty() { Vec::new() } else { candidates(conn, &wanted, &lexicon.cjk_runs(&format!("{title} {north_star}")))? };
    let place = |spec: &Spec| match (same_text(&spec.title, title), same_text(&spec.north_star, north_star)) {
        (true, true) => (0, 0),
        (true, false) => (1, 0),
        (false, _) => ranked.iter().position(|id| *id == spec.id).map_or((3, 0), |at| (2, at)),
    };
    // 안정 정렬이라 자리가 같으면 만든 순이다.
    left.sort_by_cached_key(place);
    let mut out = Vec::new();
    for found in left {
        let id = found.id;
        let have = lexicon.keywords(&format!("{} {}", found.title, found.north_star));
        let phrase = title_phrase(title, &found.title);
        // 핵심어가 없는 글은 제목만 같아서는 중복이 아니다.
        let same_title = (same_text(&found.title, title) && (!wanted.is_empty() || same_text(&found.north_star, north_star))).then_some(1.0);
        let Some(score) = lexicon.similarity(&wanted, &have).or(same_title).or(phrase.as_ref().map(|(_, share)| *share)) else { continue };
        let pick = |from: &BTreeSet<String>, other: &BTreeSet<String>, both: bool| -> Vec<String> {
            from.iter().filter(|w| other.iter().any(|o| related(w, o)) == both).cloned().collect()
        };
        let (mut shared, only_proposed, only_existing) = (pick(&wanted, &have, true), pick(&wanted, &have, false), pick(&have, &wanted, false));
        if let Some((phrase, _)) = phrase.filter(|_| shared.is_empty()) {
            shared.push(phrase);
        }
        let text = |words: &[String]| if words.is_empty() { "-".to_owned() } else { words.join(", ") };
        let diff_summary = format!(
            "shared: {}; only in proposal: {}; only in {id}: {}",
            text(&shared),
            text(&only_proposed),
            text(&only_existing)
        );
        out.push(SimilarSpec { spec_id: id, title: found.title, score, diff_summary, shared, only_proposed, only_existing });
        if out.len() == limits.similar_limit().get() {
            break;
        }
    }
    Ok(out)
}
