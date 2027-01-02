//! `dotskills hub` 의 인자를 읽어 `HubStore` 를 부르고 결과를 JSON 으로 낸다. 규칙과 SQL 은 모두 저장소에 있다.
use super::artifacts::{read_source, ArtifactMeta};
use super::base::{Base, Target};
use super::brief::{BriefFormat, BriefTarget};
use super::budget::BudgetRequest;
use super::checkpoint::Worktree;
use super::intel::{ProposeAction, Resolution, ReviseSpec, SimilarSpec};
use super::server::Port;
use super::settings::Settings;
use super::spec_cli;
use super::store::*;
use super::types::*;
use super::workflow::{freshness, repair};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;

type Result<T> = std::result::Result<T, Error>;
/// 둘 다 사람과 기계가 함께 읽는 글이다. 오류는 `{ "code", "message" }` JSON.
pub type Output = std::result::Result<String, String>;

/// 저장소에 닿기 전에 명령줄에서 걸린 오류는 `code` 를 직접 정하고, 나머지는 `HubError` 를 그대로 쓴다.
#[derive(Debug)]
struct Error(Value);

fn err(code: &str, message: impl Into<String>) -> Error {
    Error(json!({ "code": code, "message": message.into() }))
}

impl From<HubError> for Error {
    fn from(e: HubError) -> Self {
        Self(e.to_json())
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        HubError::from(e).into()
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        err("invalid_json", e.to_string())
    }
}

/// 오프라인으로 추린 후보만 받아 뜻을 견주는 선택 어댑터.
pub trait Semantic {
    fn compare(&self, proposal: &Value, candidates: &[SimilarSpec]) -> Value;
}

#[derive(Debug)]
pub struct ServeOptions {
    pub root: PathBuf,
    pub db: PathBuf,
    pub host: String,
    pub port: Port,
    pub open: bool,
}

#[derive(Default)]
struct Args {
    words: Vec<String>,
    flags: BTreeMap<String, String>,
}

impl Args {
    fn parse(args: &[String]) -> Result<Self> {
        let mut a = Self::default();
        let mut it = args.iter();
        while let Some(arg) = it.next() {
            let Some(key) = arg.strip_prefix("--") else {
                a.words.push(arg.clone());
                continue;
            };
            let value = match key {
                "json" | "auto" | "open" | "no-open" | "verify" | "release" | "checked" | "immutable" | "semantic" | "force-new"
                | "srpt" | "claim" | "delta" | "with-recall" | "strict-budget" => "1",
                "root" | "db" | "issue" | "spec" | "agent" | "title" | "north-star" | "author" | "created-by" | "kind"
                | "body" | "priority" | "position" | "goal" | "parent" | "assignee" | "owns" | "reads" | "fails"
                | "needs" | "verify-cmd" | "to" | "status" | "brief-hash" | "summary" | "payload" | "stage" | "sha"
                | "test-cmd" | "test-summary" | "reviewer" | "artifact-sha256" | "verdict" | "notes" | "file" | "mime"
                | "format" | "budget-tokens" | "host" | "port" | "nodes-json" | "note" | "action" | "add-node"
                | "amended-text" | "context-window" | "query" | "since" | "top" | "repo" | "base" | "budget-ratio" | "base-version"
                | "base-nodes" => it
                    .next()
                    .filter(|x| !x.starts_with("--") && !x.trim().is_empty())
                    .ok_or_else(|| err("missing_argument", arg))?,
                _ => return Err(err("unknown_option", arg)),
            };
            if a.flags.insert(key.into(), value.into()).is_some() {
                return Err(err("duplicate_option", arg));
            }
        }
        Ok(a)
    }

    fn opt(&self, key: &str) -> Option<&str> {
        self.flags.get(key).map(String::as_str)
    }

    fn has(&self, key: &str) -> bool {
        self.flags.contains_key(key)
    }

    fn req(&self, key: &str) -> Result<&str> {
        self.opt(key).ok_or_else(|| err("missing_argument", format!("--{key}")))
    }

    fn word(&self, i: usize) -> &str {
        self.words.get(i).map_or("", String::as_str)
    }

    fn owned(&self, key: &str) -> Option<String> {
        self.opt(key).map(String::from)
    }

    fn text(&self, key: &str) -> String {
        self.owned(key).unwrap_or_default()
    }

    fn parsed<T: FromStr<Err = HubError>>(&self, key: &str) -> Result<Option<T>> {
        Ok(self.opt(key).map(str::parse).transpose()?)
    }

    fn req_parsed<T: FromStr<Err = HubError>>(&self, key: &str) -> Result<T> {
        Ok(self.req(key)?.parse()?)
    }

    fn number<T: FromStr>(&self, key: &str) -> Result<Option<T>> {
        let bad = |_| err("invalid_number", format!("--{key} is not a valid number"));
        self.opt(key).map(|s| s.parse().map_err(bad)).transpose()
    }

    /// `at` 번째 낱말이나 `--<key>` 로 준 ID. 둘 다 주면 한쪽을 조용히 버리지 않고 거절한다.
    fn chosen<T: FromStr<Err = HubError>>(&self, at: usize, key: &str) -> Result<Option<T>> {
        match (self.words.get(at), self.opt(key)) {
            (Some(_), Some(_)) => Err(err("invalid_arguments", format!("give the ID once, as a word or with --{key}"))),
            (Some(id), None) => Ok(Some(id.parse()?)),
            (None, Some(id)) => Ok(Some(id.parse()?)),
            (None, None) => Ok(None),
        }
    }

    /// 세 번째 낱말이나 `--<key>` 로 준, 꼭 있어야 하는 ID.
    fn id<T: FromStr<Err = HubError>>(&self, key: &str) -> Result<T> {
        self.chosen(2, key)?.ok_or_else(|| err("missing_argument", format!("--{key}")))
    }

    /// `brief` 와 `checkpoint` 가 함께 쓰는, 이슈를 고른 결과. 고르지 않았으면 없다.
    fn issue(&self) -> Result<Option<IssueId>> {
        self.chosen(1, "issue")
    }

    fn csv(&self, key: &str) -> Vec<String> {
        listed(self.opt(key).into_iter().flat_map(|s| s.split(',')))
    }

    /// 경로 목록. `src/{a,b}.rs` 의 중괄호 안 쉼표는 글롭의 것이다.
    fn paths(&self, key: &str) -> Vec<String> {
        let mut depth = 0usize;
        let between = |c: char| {
            match c {
                '{' => depth += 1,
                '}' => depth = depth.saturating_sub(1),
                _ => {}
            }
            c == ',' && depth == 0
        };
        listed(self.opt(key).unwrap_or_default().split(between))
    }

    fn author(&self) -> &str {
        self.opt("created-by").or(self.opt("author")).or(self.opt("agent")).unwrap_or("cli")
    }

    /// `--nodes-json` 과 `--add-node` 의 노드. 값은 JSON 이거나 JSON 파일 경로다.
    fn nodes(&self) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for raw in ["nodes-json", "add-node"].into_iter().filter_map(|key| self.opt(key)) {
            let value = if raw.trim_start().starts_with(['[', '{']) {
                serde_json::from_str(raw)?
            } else {
                serde_json::from_slice(&fs::read(raw)?)?
            };
            match value {
                Value::Array(nodes) => out.extend(nodes),
                Value::Object(_) => out.push(value),
                _ => return Err(err("invalid_json", "expected a node or an array of nodes")),
            }
        }
        Ok(out)
    }
}

fn listed<'a>(items: impl Iterator<Item = &'a str>) -> Vec<String> {
    items.map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect()
}

/// `serve` 는 서버를 띄우는 쪽이 준다. 명령줄은 주소와 포트를 확인해 넘기기만 한다.
pub fn run_cli_with_serve(args: &[String], serve: impl FnOnce(ServeOptions) -> Output) -> Output {
    run_cli_with_adapters(args, serve, None)
}

pub fn run_cli_with_adapters(
    args: &[String],
    serve: impl FnOnce(ServeOptions) -> Output,
    semantic: Option<&dyn Semantic>,
) -> Output {
    dispatch(args, serve, semantic).map_err(|e| e.0.to_string())
}

fn dispatch(args: &[String], serve: impl FnOnce(ServeOptions) -> Output, semantic: Option<&dyn Semantic>) -> Result<String> {
    let a = Args::parse(args)?;
    let root = PathBuf::from(a.opt("root").unwrap_or("."));
    let db = a.opt("db").map_or_else(|| root.join(DEFAULT_DB), PathBuf::from);
    let command = a.word(0);
    let max = match (command, a.word(1)) {
        ("spec", "show" | "approve" | "add-node" | "revise" | "resolve-conflict")
        | ("issue", "show" | "move" | "add-constraint" | "link-spec" | "set-owns") => 3,
        ("spec" | "issue" | "artifact" | "brief" | "checkpoint", _) => 2,
        _ => 1,
    };
    if a.words.len() > max {
        return Err(err("invalid_arguments", "unexpected positional argument"));
    }
    if command == "serve" {
        let host = a.opt("host").unwrap_or("127.0.0.1");
        if host != "127.0.0.1" {
            return Err(err("invalid_host", "loopback only"));
        }
        let port = match a.number("port")? {
            Some(port) => Port::Exact(port),
            None => Port::Preferred(Settings::beside(&db).port()),
        };
        let open = match (a.has("open"), a.has("no-open")) {
            (true, true) => return Err(err("invalid_arguments", "choose --open or --no-open")),
            (open, _) => open,
        };
        return serve(ServeOptions { root, db, host: host.into(), port, open }).map_err(|e| err("serve", e));
    }
    if command == "guard-check" {
        return Err(err("invalid_arguments", "guard-check must be the first argument"));
    }
    if command != "init" && !db.is_file() {
        return Err(err("not_initialized", "run hub init"));
    }
    let mut store = HubStore::open(&db)?;
    let value = match command {
        "init" => json!({ "db": db, "schema_version": super::schema::SCHEMA_VERSION }),
        "spec" => spec(&mut store, &a, semantic)?,
        "issue" => issue(&mut store, &a)?,
        "claim" => claim(&mut store, &a)?,
        "event" => event(&mut store, &a)?,
        "stamp" => stamp(&mut store, &a)?,
        "artifact" => artifact(&mut store, &a)?,
        "next" => {
            let agent = if a.has("claim") { Some(a.req("agent")?) } else { None };
            let next = super::scheduler::next(&mut store, a.parsed("spec")?, a.has("srpt"), agent)?;
            json!(next.map(|i| json!({"id":i.id,"title":i.title,"status":i.status,"assignee":i.assignee,"owns":i.owns})))
        }
        "recall" => out(super::recall::search(&store, &root, a.req("query")?, a.number("top")?.unwrap_or(3))?)?,
        "pregate" => super::pregate::run(
            a.opt("repo").map(Path::new).unwrap_or(&root),
            &store.get_issue(a.req_parsed("issue")?)?,
            a.opt("base"),
        )?,
        "brief" if a.has("delta") => {
            let mut delta = super::delta_brief::build(
                &store, &root, a.req_parsed("issue")?, a.number("since")?, a.has("with-recall"),
            )?;
            let prefix = delta.as_object_mut().unwrap().remove("spec_prefix").unwrap();
            #[derive(Serialize)]
            struct Page { spec_prefix: Value, #[serde(flatten)] changes: Value }
            return Ok(serde_json::to_string(&Page { spec_prefix: prefix, changes: delta })?);
        }
        "brief" => return brief(&store, &a),
        "checkpoint" => checkpoint(&mut store, &a, &root, &db)?,
        "import-linear" => store.import_linear(&fs::read(a.req("file")?)?, a.parsed("spec")?, a.has("verify"))?,
        _ => return Err(err("unknown_command", command)),
    };
    Ok(if a.has("json") { value.to_string() } else { serde_json::to_string_pretty(&value)? })
}

fn out(value: impl Serialize) -> Result<Value> {
    Ok(serde_json::to_value(value)?)
}

fn spec(store: &mut HubStore, a: &Args, semantic: Option<&dyn Semantic>) -> Result<Value> {
    let by = a.author().to_owned();
    let seen = spec_cli::seen(a.word(1), a.opt("base-version"), a.opt("base-nodes"))?;
    let stale = |e| Error(spec_cli::stale(e));
    match a.word(1) {
        "create" => {
            if a.has("nodes-json") || a.has("add-node") {
                return Err(err("invalid_arguments", "use spec propose to create a spec together with its nodes"));
            }
            let new = NewSpec { title: a.req("title")?.into(), north_star: a.req("north-star")?.into(), created_by: by };
            out(store.create_spec(&new)?)
        }
        "propose" => {
            let proposal = json!({
                "title": a.req("title")?, "northStar": a.req("north-star")?, "nodes": a.nodes()?,
                "createdBy": by, "forceNew": a.has("force-new"),
            });
            let result = store.propose_spec(&serde_json::from_value(proposal.clone())?)?;
            let code = match result.action {
                ProposeAction::Created => None,
                ProposeAction::SimilarFound => Some("SIMILAR_FOUND"),
                ProposeAction::ConflictDetected => Some("CONFLICT_DETECTED"),
            };
            let mut value = out(&result)?;
            if let Some(code) = code {
                value["code"] = json!(code);
            }
            if a.has("semantic") && !result.similar.is_empty() {
                value["semantic"] = json!(semantic.map(|adapter| adapter.compare(&proposal, &result.similar)));
            }
            Ok(value)
        }
        "revise" => {
            let change = ReviseSpec {
                title: a.owned("title"),
                north_star: a.owned("north-star"),
                note: a.req("note")?.into(),
                author: by,
                add_nodes: serde_json::from_value(json!(a.nodes()?))?,
                update_nodes: Vec::new(),
            };
            let id = a.id("spec")?;
            out(store.at_version(Base::of(Target::revise(id, &change), seen), |store| store.revise_spec(id, &change)).map_err(stale)?)
        }
        "list" => out(store.list_specs()?),
        "show" => {
            let id = a.id("spec")?;
            Ok(json!({ "spec": store.get_spec(id)?, "nodes": store.list_spec_nodes(id)? }))
        }
        "approve" => {
            let patch = SpecPatch {
                status: Some(SpecStatus::Approved),
                author: by,
                note: a.opt("note").unwrap_or("approved").into(),
                ..SpecPatch::default()
            };
            let id = a.id("spec")?;
            out(store.at_version(Base::of(Target::patch(id, &patch), seen), |store| store.update_spec(id, &patch)).map_err(stale)?)
        }
        "add-node" => {
            let id = a.id("spec")?;
            let node = NewNode {
                kind: a.req_parsed("kind")?,
                title: a.req("title")?.into(),
                body: a.req("body")?.into(),
                spec_id: Some(id),
                issue_id: None,
                priority: a.parsed("priority")?.unwrap_or_default(),
                checked: a.has("checked"),
                immutable: a.has("immutable"),
                position: a.number("position")?,
                created_by: by,
            };
            out(store.at_version(Base::of(Target::add_node(id), seen), |store| store.add_node(&node)).map_err(stale)?)
        }
        "conflicts" => out(store.list_conflicts(a.parsed("spec")?, a.parsed("status")?)?),
        "resolve-conflict" => {
            let id = a.word(2).parse()?;
            let how = Resolution::new(a.req_parsed("action")?, a.opt("amended-text"))?;
            out(store.resolve_conflict(id, how, a.req("note")?, &by)?)
        }
        other => Err(err("unknown_command", format!("spec {other}"))),
    }
}

fn issue(store: &mut HubStore, a: &Args) -> Result<Value> {
    match a.word(1) {
        "list" => out(store.list_issues(IssueFilter { status: a.parsed("status")?, spec_id: a.parsed("spec")? })?),
        "show" => out(store.get_issue(a.id("issue")?)?),
        "create" => out(store.create_issue(&NewIssue {
            title: a.req("title")?.into(),
            goal: a.req("goal")?.into(),
            spec_id: a.parsed("spec")?,
            parent_id: a.parsed("parent")?,
            external_ref: None,
            priority: a.parsed("priority")?.unwrap_or_default(),
            assignee: a.text("assignee"),
            owns: a.paths("owns"),
            reads: a.paths("reads"),
            needs: a.csv("needs").iter().map(|id| id.parse()).collect::<HubResult<_>>()?,
            fails: a.csv("fails"),
            verify_cmd: a.text("verify-cmd"),
            created_by: a.author().into(),
        })?),
        "move" => {
            let (id, to) = (a.id("issue")?, a.req_parsed("to")?);
            out(store.transition_issue_with_brief(id, to, a.author(), a.opt("brief-hash"))?)
        }
        "link-spec" => out(repair::link_spec(store, a.id("issue")?, a.req_parsed("spec")?, &a.req_parsed("brief-hash")?, a.author())?),
        "set-owns" => out(repair::set_owns(store, a.id("issue")?, a.paths("owns"), &a.req_parsed("brief-hash")?, a.author())?),
        "add-constraint" => out(store.add_constraint(a.id("issue")?, a.req("title")?, a.req("body")?, a.author())?),
        other => Err(err("unknown_command", format!("issue {other}"))),
    }
}

/// 잡거나 놓은 뒤 이 에이전트가 이슈에서 쥐고 있는 경로 전부를 돌려준다.
fn claim(store: &mut HubStore, a: &Args) -> Result<Value> {
    let (id, agent) = (a.req_parsed("issue")?, a.req("agent")?);
    if a.has("release") {
        store.release_claims(id, Some(agent))?;
    } else {
        store.claim_paths(id, agent, &a.paths("owns"), &a.paths("reads"))?;
    }
    let mut held = store.list_claims(Some(id), true)?;
    held.retain(|c| c.agent == agent);
    out(held)
}

fn event(store: &mut HubStore, a: &Args) -> Result<Value> {
    let event = store.record_event(&NewEvent {
        agent: a.req("agent")?.into(),
        kind: a.req("kind")?.into(),
        summary: a.req("summary")?.into(),
        issue_id: a.parsed("issue")?,
        spec_id: a.parsed("spec")?,
        payload: a.opt("payload").map(serde_json::from_str).transpose()?.unwrap_or_default(),
        created_at: None,
    })?;
    Ok(json!({ "seq": event.seq }))
}

fn stamp(store: &mut HubStore, a: &Args) -> Result<Value> {
    let stage = a.req_parsed("stage")?;
    let implied = match stage {
        StampStage::R1Fail | StampStage::R2Fail => StampVerdict::Fail,
        StampStage::R1Pass | StampStage::R2Pass | StampStage::DoneProof => StampVerdict::Pass,
    };
    let new = NewStamp {
        stage,
        commit_sha: a.req("sha")?.into(),
        test_cmd: a.req("test-cmd")?.into(),
        test_summary: a.req("test-summary")?.into(),
        reviewer_model: a.req("reviewer")?.into(),
        author_model: a.text("author"),
        artifact_sha256: a.text("artifact-sha256"),
        verdict: a.parsed("verdict")?.unwrap_or(implied),
        notes: a.text("notes"),
    };
    out(store.add_stamp_with_brief(a.req_parsed("issue")?, &new, a.opt("brief-hash"))?)
}

fn artifact(store: &mut HubStore, a: &Args) -> Result<Value> {
    match a.word(1) {
        "list" => out(store.list_artifacts(a.parsed("issue")?, a.parsed("spec")?)?),
        "add" => {
            let source = Path::new(a.req("file")?);
            let meta = ArtifactMeta {
                title: a.req("title")?.into(),
                mime_type: mime(a.opt("mime"), source)?,
                issue_id: a.parsed("issue")?,
                spec_id: a.parsed("spec")?,
                created_by: a.author().into(),
            };
            out(store.save_artifact(&meta, &read_source(source)?)?)
        }
        other => Err(err("unknown_command", format!("artifact {other}"))),
    }
}

fn mime(named: Option<&str>, source: &Path) -> Result<ArtifactMime> {
    let found = named.map_or_else(|| ArtifactMime::from_file_name(source), |name| name.parse().ok());
    found.ok_or_else(|| err("invalid_mime", "unsupported artifact type"))
}

/// 이슈를 적지 않으면 `brief` 와 같은 규칙으로 고른다. 훅은 어느 이슈인지 모른 채 부른다.
fn checkpoint(store: &mut HubStore, a: &Args, root: &Path, db: &Path) -> Result<Value> {
    if !a.has("auto") && !a.has("note") {
        return Err(err("missing_argument", "--auto or --note"));
    }
    // `--agent` 는 적은 사람이기도 하므로 이슈와 함께 줄 수 있다.
    let target = match (a.issue()?, a.opt("agent")) {
        (Some(id), _) => BriefTarget::Issue(id),
        (None, Some(agent)) => BriefTarget::Agent(agent),
        (None, None) => BriefTarget::Active,
    };
    let tree = if a.has("auto") { Worktree { evidence: freshness::evidence(root, db), ..Worktree::capture(root) } } else { Worktree::default() };
    out(store.add_checkpoint(target, &tree, &a.text("note"), a.author())?)
}

fn brief(store: &HubStore, a: &Args) -> Result<String> {
    let target = match (a.issue()?, a.opt("agent")) {
        (Some(_), Some(_)) => return Err(err("invalid_arguments", "choose an issue or an agent")),
        (Some(id), None) => BriefTarget::Issue(id),
        (None, Some(agent)) => BriefTarget::Agent(agent),
        (None, None) => BriefTarget::Active,
    };
    let format = match a.opt("format").unwrap_or(if a.has("json") { "json" } else { "compact" }) {
        "json" => BriefFormat::Json,
        "compact" => BriefFormat::Compact,
        _ => return Err(err("invalid_format", "expected compact or json")),
    };
    let budget = BudgetRequest {
        tokens: a.number("budget-tokens")?,
        context_window: a.parsed("context-window")?,
        ratio: a.parsed("budget-ratio")?,
        strict: a.has("strict-budget"),
    };
    Ok(store.brief(target, &budget, format)?)
}
