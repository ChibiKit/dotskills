//! 명세를 고치는 명령의 `--base-version`·`--base-nodes`. API 의 `baseVersion`·`baseNodes` 와 뜻이 같고, 판정은 `base` 가 한다.
use super::base::{self, SeenNodes, SeenSpec};
use super::types::*;
use serde_json::{json, Value};

/// 부른 쪽이 보고 고치는 판. 둘 다 주지 않으면 `None` 이고, 그때는 전처럼 판을 견주지 않는다.
/// 플래그를 받지 않는 명령에 주면 조용히 버리지 않고 거절한다.
pub(super) fn seen(command: &str, version: Option<&str>, nodes: Option<&str>) -> HubResult<Option<SeenSpec>> {
    let version = match (version, nodes) {
        (None, None) => return Ok(None),
        (None, Some(_)) => return Err(HubError::invalid("--base-nodes goes with --base-version")),
        (Some(version), _) => version,
    };
    if !matches!(command, "revise" | "approve" | "add-node") {
        return Err(HubError::invalid("--base-version goes with spec revise, approve or add-node"));
    }
    let version = version.parse().ok().and_then(base::seen_version);
    let version = version.ok_or_else(|| HubError::invalid("--base-version must be a positive integer"))?;
    Ok(Some((version, nodes.map(seen_nodes).transpose()?)))
}

/// JSON 객체이거나 그 파일의 경로.
fn seen_nodes(raw: &str) -> HubResult<SeenNodes> {
    let text = if raw.trim_start().starts_with(['{', '[']) { raw.to_owned() } else { std::fs::read_to_string(raw)? };
    let nodes = serde_json::from_str(&text).ok().as_ref().and_then(base::seen_nodes);
    nodes.ok_or_else(|| HubError::invalid("--base-nodes must map node ids to their updatedAt, as JSON or a JSON file"))
}

/// 명세의 판이 어긋난 오류는 API 처럼 지금 판을 숫자로 알린다.
pub(super) fn stale(error: HubError) -> Value {
    let HubError::StaleBrief { current } = &error else { return error.to_json() };
    let Ok(version) = current.parse::<i64>() else { return error.to_json() };
    let message = format!("the spec is now at version {version}; read it again before saving");
    json!({ "code": error.code(), "message": message, "currentVersion": version })
}
