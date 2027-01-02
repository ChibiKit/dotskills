//! 명세를 고치는 명령의 `--base-version`·`--base-nodes`. API 의 `baseVersion`·`baseNodes` 와 뜻이 같고, 판정은 `base` 가 한다.
use super::base::{Base, Relies, SeenNodes, Target};
use super::types::*;
use serde_json::{json, Value};

/// 부른 쪽이 보고 고치는 판. 플래그를 받지 않는 명령에 주면 조용히 버리지 않고 거절한다.
pub(super) struct Seen {
    version: i64,
    nodes: Option<SeenNodes>,
    approving: bool,
}

impl Seen {
    /// 둘 다 주지 않으면 `None` 이고, 그때는 전처럼 판을 견주지 않는다.
    pub(super) fn read(command: &str, version: Option<&str>, nodes: Option<&str>) -> HubResult<Option<Self>> {
        let version = match (version, nodes) {
            (None, None) => return Ok(None),
            (None, Some(_)) => return Err(HubError::invalid("--base-nodes goes with --base-version")),
            (Some(version), _) => version,
        };
        if !matches!(command, "revise" | "approve" | "add-node") {
            return Err(HubError::invalid("--base-version goes with spec revise, approve or add-node"));
        }
        let version = version.parse().ok().filter(|version| *version >= 1);
        Ok(Some(Self {
            version: version.ok_or_else(|| HubError::invalid("--base-version must be a positive integer"))?,
            nodes: nodes.map(seen_nodes).transpose()?,
            approving: command == "approve",
        }))
    }

    /// 승인은 노드 전부에, 다른 편집은 밝힌 노드에 기댄다.
    pub(super) fn base(self, spec: SpecId) -> Base {
        let relies = if self.approving { Relies::WholeSpec } else { Relies::Nodes(self.nodes.iter().flat_map(|nodes| nodes.keys().copied()).collect()) };
        Base { target: Target::Spec(spec, relies), version: self.version, nodes: self.nodes }
    }
}

/// 노드 ID 마다 읽은 `updatedAt` 을 적은 JSON 객체이거나 그 파일의 경로.
fn seen_nodes(raw: &str) -> HubResult<SeenNodes> {
    let wrong = || HubError::invalid("--base-nodes must map node ids to their updatedAt, as JSON or a JSON file");
    let text = if raw.trim_start().starts_with(['{', '[']) { raw.to_owned() } else { std::fs::read_to_string(raw)? };
    let Ok(Value::Object(nodes)) = serde_json::from_str(&text) else { return Err(wrong()) };
    nodes.iter().map(|(id, at)| Some((id.parse().ok()?, at.as_str()?.to_owned()))).collect::<Option<_>>().ok_or_else(wrong)
}

/// 명세의 판이 어긋난 오류는 API 처럼 지금 판을 숫자로 알린다.
pub(super) fn stale(error: HubError) -> Value {
    let HubError::StaleBrief { current } = &error else { return error.to_json() };
    let Ok(version) = current.parse::<i64>() else { return error.to_json() };
    let message = format!("the spec is now at version {version}; read it again before saving");
    json!({ "code": error.code(), "message": message, "currentVersion": version })
}
