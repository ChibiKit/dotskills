//! 읽은 뒤로 바뀐 명세에 쓰지 않게 하는 검사. 부른 쪽은 본 판(`baseVersion`)과 본 노드의 시각(`baseNodes`)을 밝힌다.
//!
//! 판을 밝히지 않은 편집은 승인 전에 판을 올리지 않으므로 판만으로는 그 편집을 알 수 없다. 그래서 노드까지 견준다.
use super::sql::*;
use super::types::*;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::collections::BTreeMap;

/// 부른 쪽이 본 노드와 그 `updatedAt`.
pub type SeenNodes = BTreeMap<NodeId, String>;
/// 부른 쪽이 본 판과, 밝혔다면 본 노드.
pub type SeenSpec = (i64, Option<SeenNodes>);

/// 이 쓰기가 기대는 노드. 여기 든 노드가 본 것과 다르면 거절한다.
#[derive(Debug, Clone)]
pub enum Relies {
    /// 명세의 글만 고친다. 글은 누가 고쳐도 판이 오르므로 노드는 보지 않는다.
    TextOnly,
    Nodes(Vec<NodeId>),
    /// 승인. 더해지거나 지워진 노드도 안 된다.
    WholeSpec,
}

/// 명세의 몇 번째 판을 보고 고치는가. 노드는 자기가 속한 명세의 판을 따른다.
#[derive(Debug, Clone)]
pub enum Target {
    Spec(SpecId, Relies),
    Node(NodeId),
}

#[derive(Debug, Clone)]
pub struct Base {
    pub target: Target,
    pub version: i64,
    /// 없으면 `version` 의 개정에 남은 노드와 견준다.
    pub nodes: Option<SeenNodes>,
}

/// 판은 맞는데 그 판의 개정에 없는 편집이 있다. 부른 쪽이 그것을 보았는지 알 수 없다.
pub(super) struct Unrecorded(pub SpecId);

impl Base {
    /// 판이나 본 노드가 다르면 `StaleBrief` 에 지금 판을 담는다.
    pub(super) fn check(&self, conn: &Connection) -> HubResult<Option<Unrecorded>> {
        let (id, relies) = match &self.target {
            Target::Spec(id, relies) => (*id, relies.clone()),
            Target::Node(id) => {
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
            let same = matches!(relies, Relies::TextOnly) || recorded(conn, id, current, &now, &relies)?;
            return Ok((!same).then_some(Unrecorded(id)));
        };
        let same = match relies {
            Relies::TextOnly => true,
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
        Relies::TextOnly => true,
        // 개정 뒤에 더한 노드는 더한 그대로일 때만 본 것으로 친다.
        Relies::Nodes(ids) => now.iter().filter(|n| ids.contains(&n.id)).all(|n| same(n).unwrap_or(n.updated_at == n.created_at)),
        Relies::WholeSpec => now.len() == before.len() && now.iter().all(|n| same(n) == Some(true)),
    })
}
