//! 허브 데이터베이스를 읽고 쓰는 길. 쓰기는 모두 `BEGIN IMMEDIATE` 한 번으로 끝나고 이벤트를 함께 남긴다.
//!
//! 연결 하나는 스레드 하나가 쓴다. 여러 스레드는 저마다 `HubStore::open` 을 부른다.
use super::artifacts;
use super::base::{Base, Unrecorded};
use super::brief;
use super::intel::{self, Bump};
use super::dag::Dag;
use super::schema;
use super::sql::*;
use super::types::*;
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// 저장소 루트 기준 데이터베이스 위치.
pub const DEFAULT_DB: &str = ".dotskills/hub.sqlite";
/// 데이터베이스가 있는 폴더 기준 산출물 폴더. 그 아래 어디에 두는지는 `artifacts` 가 정한다.
pub const ARTIFACT_DIR: &str = "hub-artifacts";

/// 요청 본문으로 바로 읽을 수 있는 입력. 모르는 필드는 조용히 버리지 않고 거절한다.
macro_rules! input {
    ($($(#[$meta:meta])* $name:ident { $($(#[$fmeta:meta])* $field:ident: $ty:ty),+ $(,)? })+) => {$(
        $(#[$meta])*
        #[derive(Debug, Clone, Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name { $($(#[$fmeta])* pub $field: $ty),+ }
    )+};
}
pub(super) use input;

input! {
    NewSpec { title: String, north_star: String, #[serde(default)] created_by: String }
    #[derive(Default)]
    SpecPatch {
        title: Option<String>,
        north_star: Option<String>,
        status: Option<SpecStatus>,
        #[serde(default)] author: String,
        #[serde(default)] note: String,
    }
    NewNode {
        kind: NodeKind,
        title: String,
        body: String,
        #[serde(default)] spec_id: Option<SpecId>,
        #[serde(default)] issue_id: Option<IssueId>,
        #[serde(default)] priority: NodePriority,
        #[serde(default)] checked: bool,
        #[serde(default)] immutable: bool,
        /// 비우면 맨 뒤.
        #[serde(default)] position: Option<i64>,
        #[serde(default)] created_by: String,
    }
    #[derive(Default)]
    NodePatch { title: Option<String>, body: Option<String>, priority: Option<NodePriority>, checked: Option<bool> }
    #[derive(Default)]
    NewIssue {
        title: String,
        goal: String,
        #[serde(default)] spec_id: Option<SpecId>,
        #[serde(default)] parent_id: Option<IssueId>,
        #[serde(default)] external_ref: Option<String>,
        #[serde(default)] priority: IssuePriority,
        #[serde(default)] assignee: String,
        #[serde(default)] owns: Vec<String>,
        #[serde(default)] reads: Vec<String>,
        #[serde(default)] needs: Vec<IssueId>,
        #[serde(default)] fails: Vec<String>,
        #[serde(default)] verify_cmd: String,
        #[serde(default)] created_by: String,
    }
    #[derive(Default)]
    IssuePatch {
        title: Option<String>,
        goal: Option<String>,
        priority: Option<IssuePriority>,
        assignee: Option<String>,
        owns: Option<Vec<String>>,
        reads: Option<Vec<String>>,
        needs: Option<Vec<IssueId>>,
        fails: Option<Vec<String>>,
        verify_cmd: Option<String>,
        /// `null` 은 떼어 내기, 생략은 그대로 두기.
        #[serde(default, deserialize_with = "nullable")] spec_id: Option<Option<SpecId>>,
        #[serde(default, deserialize_with = "nullable")] parent_id: Option<Option<IssueId>>,
        /// 다른 필드와 함께 주면 내용을 먼저 고치고 옮긴다. 옮길 수 없으면 둘 다 남지 않는다.
        status: Option<IssueStatus>,
    }
    NewStamp {
        stage: StampStage,
        commit_sha: String,
        test_cmd: String,
        test_summary: String,
        reviewer_model: String,
        #[serde(default)] author_model: String,
        #[serde(default)] artifact_sha256: String,
        verdict: StampVerdict,
        #[serde(default)] notes: String,
    }
    #[derive(Default)]
    NewEvent {
        agent: String,
        kind: String,
        summary: String,
        #[serde(default)] issue_id: Option<IssueId>,
        #[serde(default)] spec_id: Option<SpecId>,
        #[serde(default)] payload: Value,
        /// 옮겨 온 기록의 원래 시각. 비우면 지금이다.
        #[serde(default)] created_at: Option<String>,
    }
    NewArtifact {
        title: String,
        mime_type: ArtifactMime,
        sha256: String,
        size_bytes: i64,
        #[serde(default)] issue_id: Option<IssueId>,
        #[serde(default)] spec_id: Option<SpecId>,
        #[serde(default)] created_by: String,
    }
}

fn nullable<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(d).map(Some)
}

/// 다른 추적기에서 옮겨 온 이슈. 이미 끝난 일도 담아야 하므로 상태 전이 규칙을 거치지 않는 유일한 입력이다.
#[derive(Debug, Clone)]
pub struct ImportIssue {
    pub external_ref: String,
    pub title: String,
    pub goal: String,
    pub status: IssueStatus,
    pub priority: IssuePriority,
    pub assignee: String,
    pub spec_id: Option<SpecId>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct IssueFilter {
    pub status: Option<IssueStatus>,
    pub spec_id: Option<SpecId>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecSummary {
    #[serde(flatten)]
    pub spec: Spec,
    pub node_count: i64,
    pub issue_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueSummary {
    #[serde(flatten)]
    pub issue: Issue,
    pub claims: Vec<Claim>,
    pub stamps: Vec<Stamp>,
    pub artifact_count: i64,
    pub constraint_count: i64,
}

/// 명세 화면 하나에 필요한 전부.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecDetail {
    pub spec: Spec,
    pub nodes: Vec<Node>,
    pub revisions: Vec<SpecRevision>,
    pub linked_issues: Vec<IssueSummary>,
}

/// 이슈 화면 하나에 필요한 전부.
#[derive(Debug, Clone, Serialize)]
pub struct IssueDetail {
    pub issue: Issue,
    /// 이 내용을 보고 고친다는 표시. `PATCH` 의 `briefHash` 로 돌려보낸다.
    #[serde(rename = "briefHash")]
    pub brief_hash: String,
    pub nodes: Vec<Node>,
    pub claims: Vec<Claim>,
    pub stamps: Vec<Stamp>,
    pub artifacts: Vec<Artifact>,
    pub events: Vec<Event>,
}

#[must_use]
#[derive(Debug, Clone, Serialize)]
pub struct GeneratedIssues {
    pub created: Vec<Issue>,
    /// 이미 이슈가 있던 요구사항 수.
    pub skipped: usize,
}

impl NodePatch {
    /// 체크 표시는 진행 상황이고 나머지는 명세의 내용이다.
    fn rewords(&self) -> bool {
        let Self { title, body, priority, checked: _ } = self;
        title.is_some() || body.is_some() || priority.is_some()
    }
}

impl IssuePatch {
    /// 상태 말고 고칠 것이 있는가.
    fn edits(&self) -> bool {
        let Self { title, goal, priority, assignee, owns, reads, needs, fails, verify_cmd, spec_id, parent_id, status: _ } = self;
        let texts = [title, goal, assignee, verify_cmd].iter().any(|v| v.is_some());
        let lists = [owns, reads, fails].iter().any(|v| v.is_some());
        texts || lists || priority.is_some() || needs.is_some() || spec_id.is_some() || parent_id.is_some()
    }
}

pub struct HubStore {
    pub(super) conn: Connection,
    path: PathBuf,
    /// 다음 쓰기가 지켜야 할 판. `at_version` 이 걸고 `write` 가 같은 트랜잭션에서 확인한다.
    base: Option<Base>,
}

impl HubStore {
    pub fn open(path: impl AsRef<Path>) -> HubResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(dir) = path.parent().filter(|dir| !dir.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir)?;
        }
        let mut conn = Connection::open(&path)?;
        schema::initialize(&mut conn)?;
        Ok(Self { conn, path, base: None })
    }

    pub fn open_root(root: impl AsRef<Path>) -> HubResult<Self> {
        Self::open(root.as_ref().join(DEFAULT_DB))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 경로 패턴의 기준이 되는 저장소 루트. 기본 위치(`.dotskills/` 아래)가 아니면 지금 폴더로 본다.
    fn root(&self) -> PathBuf {
        let folder = self.path.parent().filter(|dir| dir.file_name() == Path::new(DEFAULT_DB).parent().and_then(Path::file_name));
        folder.and_then(Path::parent).unwrap_or(Path::new("")).into()
    }

    /// 거절하면서도 기록은 남겨야 할 때는 `T` 를 `HubResult` 로 두고 `Ok(Err(..))` 를 돌려준다.
    pub(super) fn write<T>(&mut self, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
        let base = self.base.take();
        let mut unrecorded = None;
        let out = self.commit(|tx| {
            let missed = base.as_ref().map(|base| base.check(tx)).transpose()?.flatten();
            let out = work(tx)?;
            // 입력이 틀렸으면 그것부터 알린다. 맞는 입력일 때만 겹친 편집을 탓한다.
            if let Some(Unrecorded(id)) = missed {
                unrecorded = Some(id);
                return Err(HubError::StaleBrief { current: String::new() });
            }
            Ok(out)
        });
        let Some(id) = unrecorded else { return out };
        // 그 편집을 새 판으로 남겨야 부른 쪽이 다시 읽은 것과 읽지 않은 것을 가릴 수 있다.
        let current = self.commit(|tx| intel::record_edits(tx, id))?;
        Err(HubError::StaleBrief { current: current.to_string() })
    }

    /// `together` 안에서는 그 트랜잭션의 한 부분이 된다.
    fn commit<T>(&mut self, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
        if self.conn.is_autocommit() {
            let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let out = work(&tx)?;
            tx.commit()?;
            Ok(out)
        } else {
            let part = self.conn.savepoint()?;
            let out = work(&part)?;
            part.commit()?;
            Ok(out)
        }
    }

    /// `work` 가 부르는 쓰기를 모두 한 트랜잭션에 넣는다. 실패한 쓰기는 저마다 되돌려지므로 끝은 언제나 커밋이다.
    pub(super) fn together<T>(&mut self, work: impl FnOnce(&mut Self) -> HubResult<T>) -> HubResult<T> {
        self.conn.execute_batch("BEGIN IMMEDIATE")?;
        let out = work(self);
        if let Err(error) = self.conn.execute_batch("COMMIT") {
            let _ = self.conn.execute_batch("ROLLBACK");
            return Err(error.into());
        }
        out
    }

    /// 판을 밝힌 노드 편집은 언제나 판을 올리므로 같은 판을 본 다음 편집이 걸린다.
    fn bump(&self) -> Bump {
        if self.base.is_some() { Bump::Always } else { Bump::IfApproved }
    }

    /// `work` 의 첫 쓰기를, 읽은 뒤로 명세가 바뀌지 않았을 때만 한다. `base` 가 없으면 그냥 쓴다.
    pub fn at_version<T>(&mut self, base: Option<Base>, work: impl FnOnce(&mut Self) -> HubResult<T>) -> HubResult<T> {
        self.base = base;
        let out = work(self);
        self.base = None;
        out
    }

    /// 여러 번 나눠 읽어도 한 시점의 내용만 보게 한다.
    pub(super) fn read<T>(&self, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
        let tx = self.conn.unchecked_transaction()?;
        work(&tx)
    }

    // 명세

    pub fn create_spec(&mut self, new: &NewSpec) -> HubResult<Spec> {
        self.write(|tx| {
            let spec = insert_spec(tx, new)?;
            snapshot(tx, &spec, &spec.created_by, Note::Text("created"))?;
            log(tx, None, Some(spec.id), &spec.created_by, "spec.created", &spec.title, json!({}))?;
            Ok(spec)
        })
    }

    pub fn get_spec(&self, id: SpecId) -> HubResult<Spec> {
        spec(&self.conn, id)
    }

    pub fn find_spec_by_title(&self, title: &str) -> HubResult<Option<Spec>> {
        spec_by_title(&self.conn, title)
    }

    pub fn list_specs(&self) -> HubResult<Vec<SpecSummary>> {
        let sql = "SELECT s.*,(SELECT count(*) FROM nodes n WHERE n.spec_id=s.id) AS node_count,
            (SELECT count(*) FROM issues i WHERE i.spec_id=s.id) AS issue_count FROM specs s ORDER BY s.rowid";
        all(&self.conn, sql, [], |r| {
            Ok(SpecSummary { spec: spec_row(r)?, node_count: r.get("node_count")?, issue_count: r.get("issue_count")? })
        })
    }

    pub fn list_revisions(&self, id: SpecId) -> HubResult<Vec<SpecRevision>> {
        all(&self.conn, "SELECT * FROM spec_revisions WHERE spec_id=?1 ORDER BY id", [id], revision_row)
    }

    pub fn spec_detail(&self, id: SpecId) -> HubResult<SpecDetail> {
        self.read(|conn| {
            Ok(SpecDetail {
                spec: spec(conn, id)?,
                nodes: nodes_of_spec(conn, id)?,
                revisions: self.list_revisions(id)?,
                linked_issues: issue_summaries(conn, IssueFilter { spec_id: Some(id), status: None })?,
            })
        })
    }

    pub fn delete_spec(&mut self, id: SpecId, agent: &str) -> HubResult<()> {
        self.write(|tx| {
            let spec = spec(tx, id)?;
            ensure_all_mutable(&nodes_of_spec(tx, id)?)?;
            tx.execute("DELETE FROM specs WHERE id=?1", [id])?;
            log(tx, None, None, agent, "spec.deleted", &spec.title, json!({ "id": id }))?;
            Ok(())
        })
    }

    // 명세와 이슈에 붙는 노드

    pub fn add_node(&mut self, new: &NewNode) -> HubResult<Node> {
        self.write(|tx| {
            ensure_owner_open(tx, new.issue_id)?;
            let node = insert_node(tx, new)?;
            let kind = if node.kind == NodeKind::Constraint { "constraint.added" } else { node_event(&node) };
            log_node(tx, &node, &node.created_by, kind, "added")?;
            intel::node_edited(tx, &node, &node.created_by, NodeChange::Added, Bump::IfApproved)?;
            Ok(node)
        })
    }

    /// 실패에서 얻은 제약을 이슈에 영구히 붙인다.
    pub fn add_constraint(&mut self, issue_id: IssueId, title: &str, body: &str, by: &str) -> HubResult<Node> {
        self.add_node(&NewNode {
            kind: NodeKind::Constraint,
            title: title.into(),
            body: body.into(),
            spec_id: None,
            issue_id: Some(issue_id),
            priority: NodePriority::default(),
            checked: false,
            immutable: true,
            position: None,
            created_by: by.into(),
        })
    }

    pub fn get_node(&self, id: NodeId) -> HubResult<Node> {
        node(&self.conn, id)
    }

    pub fn list_spec_nodes(&self, id: SpecId) -> HubResult<Vec<Node>> {
        nodes_of_spec(&self.conn, id)
    }

    pub fn list_issue_nodes(&self, id: IssueId) -> HubResult<Vec<Node>> {
        nodes_of_issue(&self.conn, id)
    }

    pub fn update_node(&mut self, id: NodeId, patch: &NodePatch, agent: &str) -> HubResult<Node> {
        let bump = self.bump();
        self.write(|tx| {
            let node = node(tx, id)?;
            ensure_owner_open(tx, node.issue_id)?;
            let node = patch_node(tx, node, patch)?;
            log_node(tx, &node, agent, node_event(&node), "updated")?;
            if patch.rewords() || bump == Bump::Always {
                intel::node_edited(tx, &node, agent, NodeChange::Updated, bump)?;
            }
            Ok(node)
        })
    }

    pub fn delete_node(&mut self, id: NodeId, agent: &str) -> HubResult<()> {
        let bump = self.bump();
        self.write(|tx| {
            let node = node(tx, id)?;
            node.ensure_mutable()?;
            ensure_owner_open(tx, node.issue_id)?;
            tx.execute("DELETE FROM nodes WHERE id=?1", [id])?;
            log_node(tx, &node, agent, node_event(&node), "deleted")?;
            intel::node_edited(tx, &node, agent, NodeChange::Deleted, bump)
        })
    }

    // 이슈

    pub fn create_issue(&mut self, new: &NewIssue) -> HubResult<Issue> {
        self.write(|tx| insert_issue(tx, new))
    }

    /// 같은 `external_ref` 가 있으면 그 이슈를 그대로 돌려주고 두 번째 값은 거짓이다.
    pub fn import_issue(&mut self, new: &ImportIssue) -> HubResult<(Issue, bool)> {
        self.write(|tx| import_issue(tx, new))
    }

    pub fn get_issue(&self, id: IssueId) -> HubResult<Issue> {
        issue(&self.conn, id)
    }

    pub fn issue_detail(&self, id: IssueId) -> HubResult<IssueDetail> {
        self.read(|conn| {
            let issue = issue(conn, id)?;
            Ok(IssueDetail {
                brief_hash: brief::current_hash(conn, &issue)?,
                issue,
                nodes: nodes_of_issue(conn, id)?,
                claims: claims(conn, Some(id), true)?,
                stamps: stamps(conn, id)?,
                artifacts: self.list_artifacts(Some(id), None)?,
                events: self.list_issue_events(id, 200)?,
            })
        })
    }

    pub fn find_issue_by_external_ref(&self, external_ref: &str) -> HubResult<Option<Issue>> {
        issue_by_ref(&self.conn, external_ref)
    }

    pub fn list_issues(&self, filter: IssueFilter) -> HubResult<Vec<Issue>> {
        issues(&self.conn, filter)
    }

    pub fn list_issue_summaries(&self, filter: IssueFilter) -> HubResult<Vec<IssueSummary>> {
        self.read(|conn| issue_summaries(conn, filter))
    }

    /// 끝난 이슈는 고칠 수 없다.
    pub fn update_issue(&mut self, id: IssueId, patch: &IssuePatch, agent: &str) -> HubResult<Issue> {
        self.update_issue_with_brief(id, patch, agent, None)
    }

    /// 내용과 상태를 한 트랜잭션에서 고친다. `brief_hash` 를 주면 그 브리프가 아직 유효할 때만 고친다. 아니면 `STALE_BRIEF` 다.
    pub fn update_issue_with_brief(
        &mut self,
        id: IssueId,
        patch: &IssuePatch,
        agent: &str,
        brief_hash: Option<&str>,
    ) -> HubResult<Issue> {
        self.write(|tx| {
            brief::guard(tx, id, brief_hash)?;
            let mut issue = issue(tx, id)?;
            if patch.edits() {
                issue = edit_issue(tx, issue, patch, agent)?;
            }
            match patch.status {
                Some(to) => move_issue(tx, issue, to, agent),
                None if patch.edits() => Ok(issue),
                None => Err(HubError::invalid("nothing to change")),
            }
        })
    }

    /// 묶음 관계만 바꾼다. 내용이 아니므로 끝난 이슈에도 쓸 수 있고 `updated_at` 을 건드리지 않는다.
    pub fn set_parent(&mut self, id: IssueId, parent: Option<IssueId>) -> HubResult<Issue> {
        self.write(|tx| set_parent(tx, id, parent))
    }

    /// 허용된 이동이고 필요한 증거가 있을 때만 상태를 바꾼다. 끝나거나 취소되면 잡고 있던 경로를 놓는다.
    pub fn transition_issue(&mut self, id: IssueId, to: IssueStatus, agent: &str) -> HubResult<Issue> {
        self.transition_issue_with_brief(id, to, agent, None)
    }

    /// `brief_hash` 를 주면 그 브리프가 아직 유효할 때만 옮긴다. 아니면 `STALE_BRIEF` 다.
    pub fn transition_issue_with_brief(
        &mut self,
        id: IssueId,
        to: IssueStatus,
        agent: &str,
        brief_hash: Option<&str>,
    ) -> HubResult<Issue> {
        self.update_issue_with_brief(id, &IssuePatch { status: Some(to), ..IssuePatch::default() }, agent, brief_hash)
    }

    pub fn delete_issue(&mut self, id: IssueId, agent: &str) -> HubResult<()> {
        self.write(|tx| {
            let issue = issue(tx, id)?;
            if issue.status == IssueStatus::Done {
                return Err(HubError::invalid(format!("{id} is Done and cannot be deleted")));
            }
            ensure_all_mutable(&nodes_of_issue(tx, id)?)?;
            let waiting = Dag::new(edges(tx)?)?.dependents(id);
            if let Some(other) = waiting.first() {
                return Err(HubError::invalid(format!("{other} needs {id}")));
            }
            tx.execute("DELETE FROM issues WHERE id=?1", [id])?;
            log(tx, None, issue.spec_id, agent, "issue.deleted", &issue.title, json!({ "id": id }))?;
            Ok(())
        })
    }

    /// 체크되지 않은 요구사항마다 `Todo` 이슈를 하나씩 만든다. `external_ref` 가 노드를 가리켜 다시 불러도 늘지 않는다.
    pub fn generate_issues(&mut self, spec_id: SpecId) -> HubResult<GeneratedIssues> {
        self.write(|tx| {
            spec(tx, spec_id)?;
            let mut out = GeneratedIssues { created: Vec::new(), skipped: 0 };
            for node in nodes_of_spec(tx, spec_id)? {
                if node.kind != NodeKind::Requirement || node.checked || node.superseded {
                    continue;
                }
                let external_ref = format!("node:{}", node.id);
                if issue_by_ref(tx, &external_ref)?.is_some() {
                    out.skipped += 1;
                    continue;
                }
                out.created.push(insert_issue(
                    tx,
                    &NewIssue {
                        goal: if node.body.trim().is_empty() { node.title.clone() } else { node.body },
                        title: node.title,
                        spec_id: Some(spec_id),
                        external_ref: Some(external_ref),
                        priority: node.priority.into(),
                        ..NewIssue::default()
                    },
                )?);
            }
            Ok(out)
        })
    }

    pub fn dependency_graph(&self) -> HubResult<Dag> {
        Dag::new(edges(&self.conn)?)
    }

    // 소유권

    /// 한 가지 방식으로만 잡는다. 규칙은 `claim_paths` 와 같다.
    pub fn claim(&mut self, id: IssueId, agent: &str, requested: &[String], mode: ClaimMode) -> HubResult<Vec<Claim>> {
        match mode {
            ClaimMode::Own => self.claim_paths(id, agent, requested, &[]),
            ClaimMode::Read => self.claim_paths(id, agent, &[], requested),
        }
    }

    /// 패턴을 모두 잡거나 하나도 잡지 않는다. 다른 이슈의 `own` 과 겹치면 `claim.conflict` 를 남기고 거절한다.
    pub fn claim_paths(&mut self, id: IssueId, agent: &str, owns: &[String], reads: &[String]) -> HubResult<Vec<Claim>> {
        required("agent", agent)?;
        let (owns, reads) = (patterns(owns)?, patterns(reads)?);
        let root = self.root();
        let is_dir = |path: &str| root.join(path).is_dir();
        if owns.is_empty() && reads.is_empty() {
            return Err(HubError::invalid("at least one pattern is required"));
        }
        self.write(|tx| {
            let issue = issue(tx, id)?;
            if issue.status.is_closed() {
                return Err(InputProblem::IssueClosed { id, status: issue.status }.into());
            }
            let active = claims(tx, None, true)?;
            let held = active.iter().filter(|c| c.mode == ClaimMode::Own && c.issue_id != id);
            let hit = held.flat_map(|c| owns.iter().map(move |p| (c, p))).find(|(c, p)| c.pattern.overlaps_in(p, is_dir));
            if let Some((held, pattern)) = hit {
                let error = HubError::ClaimConflict(Box::new(ClaimConflict {
                    requested_pattern: pattern.clone(),
                    conflicting_issue_id: held.issue_id,
                    conflicting_agent: held.agent.clone(),
                    conflicting_pattern: held.pattern.clone(),
                }));
                let payload = error.to_json()["conflict"].take();
                log(tx, Some(id), issue.spec_id, agent, "claim.conflict", &error.to_string(), payload)?;
                return Ok(Err(error));
            }
            let mut out: Vec<Claim> = Vec::new();
            for (mode, requested) in [(ClaimMode::Own, &owns), (ClaimMode::Read, &reads)] {
                if requested.is_empty() {
                    continue;
                }
                for pattern in requested {
                    let same =
                        |c: &&Claim| c.issue_id == id && c.agent == agent && c.mode == mode && c.pattern == *pattern;
                    if out.iter().any(|c| same(&c)) {
                        continue;
                    }
                    if let Some(held) = active.iter().find(same) {
                        out.push(held.clone());
                        continue;
                    }
                    out.push(tx.query_row(
                        "INSERT INTO claims(issue_id,agent,pattern,mode,claimed_at) VALUES(?1,?2,?3,?4,?5) RETURNING *",
                        params![id, agent, pattern.as_str(), mode, timestamp(None)?],
                        claim_row,
                    )?);
                }
                let payload = json!({ "mode": mode, "patterns": requested });
                log(tx, Some(id), issue.spec_id, agent, "claim.acquired", &list(requested), payload)?;
            }
            Ok(Ok(out))
        })?
    }

    /// 이슈가 잡은 경로를 놓는다. `agent` 를 주면 그 에이전트 것만 놓는다.
    pub fn release_claims(&mut self, id: IssueId, agent: Option<&str>) -> HubResult<usize> {
        self.write(|tx| release(tx, &issue(tx, id)?, agent, agent.unwrap_or(SYSTEM)))
    }

    pub fn list_claims(&self, issue_id: Option<IssueId>, active_only: bool) -> HubResult<Vec<Claim>> {
        claims(&self.conn, issue_id, active_only)
    }

    // 검수 증거

    pub fn add_stamp(&mut self, id: IssueId, new: &NewStamp) -> HubResult<Stamp> {
        self.add_stamp_with_brief(id, new, None)
    }

    /// `brief_hash` 를 주면 그 브리프가 아직 유효할 때만 기록한다. 아니면 `STALE_BRIEF` 다.
    pub fn add_stamp_with_brief(&mut self, id: IssueId, new: &NewStamp, brief_hash: Option<&str>) -> HubResult<Stamp> {
        if !new.artifact_sha256.is_empty() && !is_sha256(&new.artifact_sha256) {
            return Err(InputProblem::BadArtifactHash.into());
        }
        if !new.stage.accepts(new.verdict) {
            return Err(HubError::invalid(format!("{} records a failed check, so its verdict must be fail", new.stage)));
        }
        self.write(|tx| {
            brief::guard(tx, id, brief_hash)?;
            let issue = issue(tx, id)?;
            let stamp = tx.query_row(
                "INSERT INTO stamps(issue_id,stage,commit_sha,test_cmd,test_summary,reviewer_model,author_model,
                 artifact_sha256,verdict,notes,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) RETURNING *",
                params![
                    id, new.stage, new.commit_sha, new.test_cmd, new.test_summary, new.reviewer_model, new.author_model,
                    new.artifact_sha256, new.verdict, new.notes, timestamp(None)?
                ],
                stamp_row,
            )?;
            let payload = json!({ "id": stamp.id, "stage": stamp.stage, "verdict": stamp.verdict });
            let summary = format!("{} {}", stamp.stage, stamp.verdict);
            let agent = if new.reviewer_model.is_empty() { SYSTEM } else { &new.reviewer_model };
            log(tx, Some(id), issue.spec_id, agent, "stamp.recorded", &summary, payload)?;
            Ok(stamp)
        })
    }

    pub fn list_stamps(&self, id: IssueId) -> HubResult<Vec<Stamp>> {
        stamps(&self.conn, id)
    }

    // 이벤트

    pub fn record_event(&mut self, new: &NewEvent) -> HubResult<Event> {
        self.write(|tx| insert_event(tx, new))
    }

    /// 같은 이슈에 `kind` 와 `payload.id` 가 같은 이벤트가 이미 있으면 `None`. 옮겨 온 댓글을 두 번 넣지 않는 데 쓴다.
    pub fn record_event_once(&mut self, new: &NewEvent) -> HubResult<Option<Event>> {
        self.write(|tx| insert_event_once(tx, new))
    }

    /// `since_seq` 뒤의 이벤트를 오래된 것부터.
    pub fn events_since(&self, since_seq: i64, limit: u32) -> HubResult<Vec<Event>> {
        all(&self.conn, "SELECT * FROM events WHERE seq>?1 ORDER BY seq LIMIT ?2", params![since_seq, limit], event_row)
    }

    /// 이슈의 최근 이벤트 `limit` 개를 오래된 것부터.
    pub fn list_issue_events(&self, id: IssueId, limit: u32) -> HubResult<Vec<Event>> {
        let sql = "SELECT * FROM (SELECT * FROM events WHERE issue_id=?1 ORDER BY seq DESC LIMIT ?2) ORDER BY seq";
        all(&self.conn, sql, params![id, limit], event_row)
    }

    pub fn latest_event_seq(&self) -> HubResult<i64> {
        Ok(self.conn.query_row("SELECT coalesce(max(seq),0) FROM events", [], |r| r.get(0))?)
    }

    // 산출물

    /// 행을 만들고 `persist` 로 파일을 쓴다. `persist` 가 실패하면 행도 남지 않는다.
    pub fn add_artifact(
        &mut self,
        new: &NewArtifact,
        persist: impl FnOnce(&Artifact) -> HubResult<()>,
    ) -> HubResult<Artifact> {
        required("title", &new.title)?;
        if !is_sha256(&new.sha256) || new.size_bytes < 0 {
            return Err(HubError::invalid("sha256 must be 64 hex digits and sizeBytes must not be negative"));
        }
        let db = self.path.clone();
        self.write(|tx| {
            check_owner(tx, new.spec_id, new.issue_id)?;
            let id = ArtifactId::from_number(next_number(tx, ArtifactId::PREFIX)?);
            let rel_path = artifacts::rel_path(&db, id, new.mime_type);
            let artifact = tx.query_row(
                "INSERT INTO artifacts(id,issue_id,spec_id,title,mime_type,rel_path,sha256,size_bytes,created_by,created_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) RETURNING *",
                params![
                    id, new.issue_id, new.spec_id, new.title, new.mime_type, rel_path, new.sha256.to_lowercase(),
                    new.size_bytes, actor(&new.created_by), timestamp(None)?
                ],
                artifact_row,
            )?;
            let payload = json!({ "id": id, "mimeType": new.mime_type });
            log(tx, new.issue_id, new.spec_id, &artifact.created_by, "artifact.added", &new.title, payload)?;
            persist(&artifact)?;
            Ok(artifact)
        })
    }

    /// `taken` 인 번호를 지나 빈 번호 하나까지 쓴 것으로 친다.
    pub(super) fn skip_artifact_numbers(&mut self, taken: impl Fn(ArtifactId) -> bool) -> HubResult<()> {
        self.write(|tx| {
            while taken(ArtifactId::from_number(next_number(tx, ArtifactId::PREFIX)?)) {}
            Ok(())
        })
    }

    pub fn get_artifact(&self, id: ArtifactId) -> HubResult<Artifact> {
        one(&self.conn, "SELECT * FROM artifacts WHERE id=?1", "artifact", id, artifact_row)
    }

    pub fn list_artifacts(&self, issue_id: Option<IssueId>, spec_id: Option<SpecId>) -> HubResult<Vec<Artifact>> {
        let sql = "SELECT * FROM artifacts WHERE (?1 IS NULL OR issue_id=?1) AND (?2 IS NULL OR spec_id=?2) ORDER BY rowid";
        all(&self.conn, sql, params![issue_id, spec_id], artifact_row)
    }

    /// 행만 지운다. 돌려준 값으로 부른 쪽이 파일을 지운다.
    pub fn delete_artifact(&mut self, id: ArtifactId, agent: &str) -> HubResult<Artifact> {
        self.write(|tx| {
            let artifact = one(tx, "DELETE FROM artifacts WHERE id=?1 RETURNING *", "artifact", id, artifact_row)?;
            let payload = json!({ "id": id });
            log(tx, artifact.issue_id, artifact.spec_id, agent, "artifact.deleted", &artifact.title, payload)?;
            Ok(artifact)
        })
    }
}
