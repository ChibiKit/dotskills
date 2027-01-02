//! REST JSON API 의 길 안내. 본문과 질의를 형식 있는 값으로 읽어 `HubStore` 를 부르고 결과를 싣기만 한다.
//! 상태 전이·증거·소유권·규칙 충돌은 명령줄과 같은 저장소가 판정한다.
use super::{
    artifacts,
    base::{Base, Relies, SeenNodes, Target},
    budget::BudgetRequest,
    intel::{ProposeSpec, Resolution, ResolveConflict, ReviseSpec},
    replay::{Once, Ticket},
    reply::Response,
    request::{Method, Request},
    server::{bad, not_found, ApiError, ApiResult, ErrorKind, ARTIFACT_BODY_LIMIT},
    sse::{self, EventBus},
    store::*,
    types::*,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    path::PathBuf,
    str::FromStr,
    time::{Duration, Instant},
};

pub struct Hub {
    db_path: PathBuf,
    writer: std::sync::Mutex<HubStore>,
    pub bus: EventBus,
    pub heartbeat: Duration,
    pub poll: Duration,
    started: Instant,
}

impl Hub {
    pub fn open(db_path: PathBuf, heartbeat: Duration, poll: Duration) -> HubResult<Self> {
        let writer = std::sync::Mutex::new(HubStore::open(&db_path)?);
        Ok(Self { db_path, writer, bus: EventBus::default(), heartbeat, poll, started: Instant::now() })
    }

    /// 연결 하나는 스레드 하나가 쓰므로 요청마다 연다.
    pub fn store(&self) -> HubResult<HubStore> {
        HubStore::open(&self.db_path)
    }

    /// 쓰고 나서 구독자를 깨운다. 거절된 쓰기도 `claim.conflict` 같은 이벤트를 남길 수 있어 결과를 가리지 않는다.
    fn write<T>(&self, work: impl FnOnce(&mut HubStore) -> HubResult<T>) -> HubResult<T> {
        let mut store = self.writer.lock().map_err(|_| HubError::invalid("hub writer unavailable"))?;
        let out = work(&mut store);
        if let Ok(seq) = store.latest_event_seq() {
            self.bus.notify(seq);
        }
        out
    }

    /// 읽은 뒤로 바뀌지 않았을 때만 쓴다.
    fn write_at<T>(&self, base: Option<Base>, work: impl FnOnce(&mut HubStore) -> HubResult<T>) -> ApiResult<T> {
        self.write(|store| store.at_version(base, work)).map_err(stale)
    }

    /// 만드는 요청. `Idempotency-Key` 가 같은 재전송에는 `base` 를 따지지 않고 처음의 답을 준다.
    fn create<T: Serialize>(&self, request: &Request, base: Option<Base>, work: impl FnOnce(&mut HubStore) -> HubResult<T>) -> ApiResult<Response> {
        let Some(ticket) = Ticket::of(request)? else { return Response::ok(self.write_at(base, work)?) };
        match self.write(|store| store.once(&ticket, |store| store.at_version(base, work))).map_err(stale)? {
            Once::Answer(answer) => Response::ok(answer),
            Once::KeyTaken => Err(Ticket::taken()),
        }
    }
}

/// 명세의 판이 어긋났으면 지금 판을 숫자로 알린다. 이슈의 `StaleBrief` 에는 해시가 들어 있어 그대로 둔다.
fn stale(error: HubError) -> ApiError {
    match error {
        HubError::StaleBrief { current } => current.parse().map_or_else(|_| HubError::StaleBrief { current }.into(), ApiError::stale_version),
        error => error.into(),
    }
}

fn base(target: Target, seen: Option<(i64, Option<SeenNodes>)>) -> Option<Base> {
    seen.map(|(version, nodes)| Base { target, version, nodes })
}

/// 본문에 `baseVersion` 과 `baseNodes` 만 받는 요청.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoFields {}

/// 이름을 적지 않은 요청은 화면 앞의 사람이 보낸 것이다.
const HUMAN: &str = "human";

fn signed(mut name: String) -> String {
    if name.trim().is_empty() {
        name = HUMAN.into();
    }
    name
}

/// 꼴이 틀린 ID 로는 아무것도 저장된 적이 없다.
pub fn id<T: FromStr<Err = HubError>>(what: &str, text: &str) -> ApiResult<T> {
    text.parse().map_err(|_| not_found(what, text))
}

fn filter<T: FromStr<Err = HubError>>(request: &Request, name: &str) -> HubResult<Option<T>> {
    request.query(name).map(str::parse).transpose()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClaimInput {
    agent: String,
    patterns: Vec<String>,
    #[serde(default)]
    mode: ClaimMode,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReleaseInput {
    agent: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConstraintInput {
    title: String,
    body: String,
    #[serde(default)]
    created_by: String,
}

/// 어떤 경로와 메서드를 받는지는 `routes` 가 먼저 가린다. 여기서 빠진 짝은 표에만 적고 잇지 않은 것이다.
pub fn route(hub: &Hub, request: &Request, path: &[&str]) -> ApiResult<Response> {
    use Method::{Delete, Get, Patch, Post};
    let missing = || ApiError::new(ErrorKind::Internal, "the route has no handler");
    let Some((&"api", path)) = path.split_first() else { return Err(missing()) };
    match (request.method, path) {
        (Get, ["health"]) => Response::ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "dbPath": hub.db_path.to_string_lossy(),
            // 산출물을 올리는 요청 본문 전체의 상한(바이트). Base64 와 나머지 필드를 포함한다.
            "artifactLimit": ARTIFACT_BODY_LIMIT,
            "uptimeMs": hub.started.elapsed().as_millis() as u64,
        })),

        (Get, ["specs"]) => Response::ok(hub.store()?.list_specs()?),
        (Post, ["specs"]) => {
            let mut new: NewSpec = request.json()?;
            new.created_by = signed(new.created_by);
            hub.create(request, None, |store| store.create_spec(&new))
        }
        (Post, ["specs", "propose"]) => {
            let mut new: ProposeSpec = request.json()?;
            new.created_by = signed(new.created_by);
            hub.create(request, None, |store| store.propose_spec(&new))
        }
        (Get, ["specs", spec]) => Response::ok(hub.store()?.spec_detail(id("spec", spec)?)?),
        (Patch, ["specs", spec]) => {
            let (mut patch, seen) = request.json_with_base::<SpecPatch>()?;
            let spec = id("spec", spec)?;
            patch.author = signed(patch.author);
            let relies = if patch.status == Some(SpecStatus::Approved) { Relies::WholeSpec } else { Relies::TextOnly };
            Response::ok(hub.write_at(base(Target::Spec(spec, relies), seen), |store| store.update_spec(spec, &patch))?)
        }
        (Post, ["specs", spec, "revise"]) => {
            let (mut change, seen) = request.json_with_base::<ReviseSpec>()?;
            let spec = id("spec", spec)?;
            change.author = signed(change.author);
            let relies = Relies::Nodes(change.update_nodes.iter().map(|edit| edit.id).collect());
            hub.create(request, base(Target::Spec(spec, relies), seen), |store| store.revise_spec(spec, &change))
        }
        (Post, ["specs", spec, "nodes"]) => {
            let (spec, mut node): (_, NewNode) = (id("spec", spec)?, request.json()?);
            if node.spec_id.is_some() || node.issue_id.is_some() {
                return Err(bad("the path names the spec; do not send specId or issueId"));
            }
            node.spec_id = Some(spec);
            node.created_by = signed(node.created_by);
            hub.create(request, None, |store| store.add_node(&node))
        }
        (Post, ["specs", spec, "generate-issues"]) => {
            let spec = id("spec", spec)?;
            Response::ok(hub.write(|store| store.generate_issues(spec))?)
        }
        (Patch, ["nodes", node]) => {
            let (patch, seen) = request.json_with_base::<NodePatch>()?;
            let node = id("node", node)?;
            Response::ok(hub.write_at(base(Target::Node(node), seen), |store| store.update_node(node, &patch, HUMAN))?)
        }
        (Delete, ["nodes", node]) => {
            let (NoFields {}, seen) = request.json_with_base()?;
            let node: NodeId = id("node", node)?;
            hub.write_at(base(Target::Node(node), seen), |store| store.delete_node(node, HUMAN))?;
            Response::ok(json!({ "deleted": node }))
        }

        (Get, ["conflicts"]) => {
            Response::ok(hub.store()?.list_conflicts(filter(request, "specId")?, filter(request, "status")?)?)
        }
        (Post, ["conflicts", conflict, "resolve"]) => {
            let (conflict, choice): (_, ResolveConflict) = (id("conflict", conflict)?, request.json()?);
            let how = Resolution::new(choice.action, choice.amended_text.as_deref())?;
            let author = signed(choice.author);
            Response::ok(hub.write(|store| store.resolve_conflict(conflict, how, &choice.note, &author))?)
        }

        (Post, ["issues", "next"]) => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Next {
                spec: Option<SpecId>,
                #[serde(default)]
                srpt: bool,
                #[serde(default)]
                claim: bool,
                agent: Option<String>,
            }
            let next: Next = request.json()?;
            let agent = if next.claim {
                Some(next.agent.as_deref().ok_or_else(|| HubError::invalid("missing agent"))?)
            } else {
                None
            };
            Response::ok(hub.write(|s| super::scheduler::next(s, next.spec, next.srpt, agent))?)
        }
        (Get, ["issues"]) => {
            let wanted = IssueFilter { status: filter(request, "status")?, spec_id: filter(request, "specId")? };
            Response::ok(hub.store()?.list_issue_summaries(wanted)?)
        }
        (Post, ["issues"]) => {
            let mut new: NewIssue = request.json()?;
            new.created_by = signed(new.created_by);
            hub.create(request, None, |store| store.create_issue(&new))
        }
        (Get, ["issues", issue]) => Response::ok(hub.store()?.issue_detail(id("issue", issue)?)?),
        (Patch, ["issues", issue]) => {
            let (patch, hash) = request.json_with_brief::<IssuePatch>()?;
            let issue = id("issue", issue)?;
            Response::ok(hub.write(|store| store.update_issue_with_brief(issue, &patch, HUMAN, hash.as_deref()))?)
        }
        (Post, ["issues", issue, "claims"]) => {
            let (issue, input): (_, ClaimInput) = (id("issue", issue)?, request.json()?);
            Response::ok(hub.write(|store| store.claim(issue, &input.agent, &input.patterns, input.mode))?)
        }
        // `agent` 를 질의나 본문으로 주면 그 에이전트의 것만 놓는다.
        (Delete, ["issues", issue, "claims"]) => {
            let (issue, input): (_, ReleaseInput) = (id("issue", issue)?, request.json()?);
            let agent = request.query("agent").or(input.agent.as_deref());
            Response::ok(json!({ "released": hub.write(|store| store.release_claims(issue, agent))? }))
        }
        (Post, ["issues", issue, "stamps"]) => {
            let (stamp, hash) = request.json_with_brief::<NewStamp>()?;
            let issue = id("issue", issue)?;
            Response::ok(hub.write(|store| store.add_stamp_with_brief(issue, &stamp, hash.as_deref()))?)
        }
        (Post, ["issues", issue, "constraints"]) => {
            let (issue, input): (_, ConstraintInput) = (id("issue", issue)?, request.json()?);
            let by = signed(input.created_by);
            Response::ok(hub.write(|store| store.add_constraint(issue, &input.title, &input.body, &by))?)
        }
        (Get, ["issues", issue, "brief"]) => {
            let tokens = request.query("budgetTokens").map(|_| request.query_int("budgetTokens", 1, 1..=i64::MAX));
            let strict = request.query("strictBudget").map(|v| v.parse().map_err(|_| bad("strictBudget must be true or false")));
            let budget = BudgetRequest {
                tokens: tokens.transpose()?.map(|n| n as usize),
                context_window: filter(request, "contextWindow")?,
                ratio: filter(request, "budgetRatio")?,
                strict: strict.transpose()?.unwrap_or(false),
            };
            Response::ok(hub.store()?.brief_view(id("issue", issue)?, &budget)?)
        }

        (Get, ["artifacts"]) => {
            Response::ok(hub.store()?.list_artifacts(filter(request, "issueId")?, filter(request, "specId")?)?)
        }
        (Post, ["artifacts"]) => {
            let (mut meta, content) = artifacts::upload(request)?;
            meta.created_by = signed(meta.created_by);
            hub.create(request, None, |store| store.save_artifact(&meta, &content))
        }
        (Get, ["artifacts", artifact, "raw"]) => artifacts::raw(hub, artifact),
        (Get, ["events"]) => sse::list(hub, request),
        _ => Err(missing()),
    }
}
