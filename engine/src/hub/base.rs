//! 읽은 뒤로 바뀐 명세에 쓰지 않게 하는 검사. 부른 쪽은 본 판(`baseVersion`)과 본 노드의 시각(`baseNodes`)을 밝힌다.
//!
//! 명령줄과 API 는 저마다의 꼴로 받은 값을 `SeenSpec` 으로 읽어 넘기기만 한다. 무엇을 견줄지는 쓰기의 종류에 따라 `Target` 이 정하고
//! `Base::check` 가 판정하므로, 같은 쓰기에는 어느 길로 오든 같은 조건이 걸린다.
//!
//! 판을 밝히지 않은 편집은 승인 전에 판을 올리지 않으므로 판만으로는 그 편집을 알 수 없다. 그래서 노드까지 견준다.
use super::intel::ReviseSpec;
use super::sql::*;
use super::store::SpecPatch;
use super::types::*;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::collections::BTreeMap;

/// 부른 쪽이 본 노드와 그 `updatedAt`.
pub type SeenNodes = BTreeMap<NodeId, String>;
/// 부른 쪽이 본 판과, 밝혔다면 본 노드.
pub type SeenSpec = (i64, Option<SeenNodes>);

/// 명세의 판을 읽는다. 첫 판이 1이다.
pub(super) fn seen_version(value: i64) -> Option<i64> {
    (value >= 1).then_some(value)
}

/// 노드 ID 마다 읽은 `updatedAt` 을 적은 JSON 객체를 읽는다.
pub(super) fn seen_nodes(value: &Value) -> Option<SeenNodes> {
    value.as_object()?.iter().map(|(id, at)| Some((id.parse().ok()?, at.as_str()?.to_owned()))).collect()
}

/// 이 쓰기가 기대는 노드. 여기 든 노드가 본 것과 다르면 거절한다.
#[derive(Debug, Clone)]
enum Relies {
    /// 이 노드들. 명세의 글만 고치거나 노드를 더하기만 하면 비어 있다. 글은 누가 고쳐도 판이 오른다.
    Nodes(Vec<NodeId>),
    /// 승인. 더해지거나 지워진 노드도 안 된다.
    WholeSpec,
}

/// 무엇에 쓰는가. 쓰기의 종류마다 만드는 함수가 하나씩 있어 부르는 쪽이 기댈 노드를 따로 정하지 못한다.
#[derive(Debug, Clone)]
pub struct Target(Write);

#[derive(Debug, Clone)]
enum Write {
    Spec(SpecId, Relies),
    Node(NodeId),
}

impl Target {
    pub fn patch(spec: SpecId, patch: &SpecPatch) -> Self {
        let relies = if patch.status == Some(SpecStatus::Approved) { Relies::WholeSpec } else { Relies::Nodes(Vec::new()) };
        Self(Write::Spec(spec, relies))
    }

    pub fn revise(spec: SpecId, change: &ReviseSpec) -> Self {
        Self(Write::Spec(spec, Relies::Nodes(change.update_nodes.iter().map(|edit| edit.id).collect())))
    }

    pub fn add_node(spec: SpecId) -> Self {
        Self(Write::Spec(spec, Relies::Nodes(Vec::new())))
    }

    /// 노드 하나를 고치거나 지운다. 판은 그 노드가 속한 명세의 것이다.
    pub fn node(id: NodeId) -> Self {
        Self(Write::Node(id))
    }
}

#[derive(Debug, Clone)]
pub struct Base {
    target: Target,
    version: i64,
    /// 없으면 `version` 의 개정에 남은 노드와 견준다.
    nodes: Option<SeenNodes>,
}

/// 판은 맞는데 그 판의 개정에 없는 편집이 있다. 부른 쪽이 그것을 보았는지 알 수 없다.
pub(super) struct Unrecorded(pub SpecId);

impl Base {
    /// 본 것을 밝히지 않은 쓰기는 견주지 않는다.
    pub fn of(target: Target, seen: Option<SeenSpec>) -> Option<Self> {
        seen.map(|(version, nodes)| Self { target, version, nodes })
    }

    /// 판이나 본 노드가 다르면 `StaleBrief` 에 지금 판을 담는다.
    pub(super) fn check(&self, conn: &Connection) -> HubResult<Option<Unrecorded>> {
        // 명세에 쓸 때는 밝힌 노드를 모두 견준다. 노드 하나에 쓸 때는 화면이 본 것을 통째로 보내도 그 노드만 견주어,
        // 서로 다른 노드를 고치는 사람들이 막히지 않게 한다.
        let (id, relies) = match &self.target.0 {
            Write::Spec(id, Relies::Nodes(ids)) => (*id, Relies::Nodes(ids.iter().chain(self.nodes.iter().flat_map(|seen| seen.keys())).copied().collect())),
            Write::Spec(id, Relies::WholeSpec) => (*id, Relies::WholeSpec),
            Write::Node(id) => {
                let owner = node(conn, *id)?.spec_id;
                let owner = owner.ok_or_else(|| HubError::invalid(format!("{id} belongs to no spec, so baseVersion cannot be checked")))?;
                (owner, Relies::Nodes(vec![*id]))
            }
        };
        let current = spec(conn, id)?.version;
        let stale = || HubError::StaleBrief { current: current.to_string() };
        if current != self.version {
            return Err(stale());
        }
        let now = nodes_of_spec(conn, id)?;
        let Some(seen) = &self.nodes else {
            let same = recorded(conn, id, current, &now, &relies)?;
            return Ok((!same).then_some(Unrecorded(id)));
        };
        let same = match relies {
            Relies::Nodes(ids) => ids.iter().all(|id| now.iter().any(|n| n.id == *id && seen.get(id) == Some(&n.updated_at))),
            Relies::WholeSpec => now.len() == seen.len() && now.iter().all(|n| seen.get(&n.id) == Some(&n.updated_at)),
        };
        if same { Ok(None) } else { Err(stale()) }
    }
}

/// `version` 의 개정에 남은 노드가 지금과 같은가.
fn recorded(conn: &Connection, id: SpecId, version: i64, now: &[Node], relies: &Relies) -> HubResult<bool> {
    let sql = "SELECT snapshot_json FROM spec_revisions WHERE spec_id=?1 AND version=?2 ORDER BY id DESC LIMIT 1";
    let snapshot: Option<Value> = conn.query_row(sql, rusqlite::params![id, version], |r| from_text(r, "snapshot_json")).optional()?;
    let before: BTreeMap<String, Value> = snapshot
        .and_then(|mut value| value["nodes"].as_array_mut().map(std::mem::take))
        .unwrap_or_default()
        .into_iter()
        .filter_map(|node| Some((node["id"].as_str()?.to_owned(), node)))
        .collect();
    let same = |node: &Node| before.get(&node.id.to_string()).map(|old| old["updatedAt"] == node.updated_at.as_str());
    Ok(match relies {
        // 개정 뒤에 더한 노드는 더한 그대로일 때만 본 것으로 친다.
        Relies::Nodes(ids) => now.iter().filter(|n| ids.contains(&n.id)).all(|n| same(n).unwrap_or(n.updated_at == n.created_at)),
        Relies::WholeSpec => now.len() == before.len() && now.iter().all(|n| same(n) == Some(true)),
    })
}
