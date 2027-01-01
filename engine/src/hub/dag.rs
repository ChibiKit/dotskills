//! `needs` 의존 그래프. `Dag` 값은 순환이 없을 때만 만들어진다.
use super::types::{HubError, HubResult, IssueId};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone)]
pub struct Dag {
    needs: BTreeMap<IssueId, BTreeSet<IssueId>>,
    levels: Vec<Vec<IssueId>>,
}

/// 의존 트리의 한 칸. 이미 펼친 이슈는 `repeated` 로만 표시해 크기가 불어나지 않는다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DagTree {
    pub id: IssueId,
    pub repeated: bool,
    pub needs: Vec<DagTree>,
}

impl Dag {
    /// 이슈와 그 선행 이슈 목록으로 그래프를 만든다. 자기 참조와 순환은 `cycle_detected` 다.
    pub fn new(edges: impl IntoIterator<Item = (IssueId, Vec<IssueId>)>) -> HubResult<Self> {
        let mut needs: BTreeMap<IssueId, BTreeSet<IssueId>> = BTreeMap::new();
        for (id, required) in edges {
            for other in &required {
                needs.entry(*other).or_default();
            }
            needs.entry(id).or_default().extend(required);
        }
        let mut waiting: BTreeMap<IssueId, usize> = needs.iter().map(|(id, n)| (*id, n.len())).collect();
        let mut dependents: BTreeMap<IssueId, Vec<IssueId>> = BTreeMap::new();
        for (id, required) in &needs {
            for other in required {
                dependents.entry(*other).or_default().push(*id);
            }
        }
        let mut levels = Vec::new();
        let mut ready: Vec<IssueId> = waiting.iter().filter(|(_, n)| **n == 0).map(|(id, _)| *id).collect();
        while !ready.is_empty() {
            let mut next = BTreeSet::new();
            for id in &ready {
                waiting.remove(id);
                for dependent in dependents.get(id).into_iter().flatten() {
                    if let Some(n) = waiting.get_mut(dependent) {
                        *n -= 1;
                        if *n == 0 {
                            next.insert(*dependent);
                        }
                    }
                }
            }
            levels.push(std::mem::replace(&mut ready, next.into_iter().collect()));
        }
        match waiting.keys().next() {
            Some(start) => Err(HubError::CycleDetected { path: cycle_path(&needs, &waiting, *start) }),
            None => Ok(Self { needs, levels }),
        }
    }

    /// 선행 이슈가 항상 앞에 오는 순서.
    pub fn topological_order(&self) -> Vec<IssueId> {
        self.levels.concat()
    }

    /// 같은 묶음 안의 이슈는 서로 기다리지 않는다.
    pub fn levels(&self) -> &[Vec<IssueId>] {
        &self.levels
    }

    pub fn needs(&self, id: IssueId) -> Vec<IssueId> {
        self.needs.get(&id).into_iter().flatten().copied().collect()
    }

    /// `id` 를 직접 기다리는 이슈.
    pub fn dependents(&self, id: IssueId) -> Vec<IssueId> {
        self.needs.iter().filter(|(_, needs)| needs.contains(&id)).map(|(other, _)| *other).collect()
    }

    /// 아무도 기다리지 않는 이슈를 뿌리로 한 트리.
    pub fn forest(&self) -> Vec<DagTree> {
        let needed: BTreeSet<IssueId> = self.needs.values().flatten().copied().collect();
        let mut seen = BTreeSet::new();
        self.needs.keys().filter(|id| !needed.contains(id)).map(|id| self.expand(*id, &mut seen)).collect()
    }

    pub fn tree(&self, root: IssueId) -> HubResult<DagTree> {
        if !self.needs.contains_key(&root) {
            return Err(HubError::not_found("issue", root));
        }
        Ok(self.expand(root, &mut BTreeSet::new()))
    }

    fn expand(&self, id: IssueId, seen: &mut BTreeSet<IssueId>) -> DagTree {
        let repeated = !seen.insert(id);
        let needs =
            if repeated { Vec::new() } else { self.needs(id).into_iter().map(|n| self.expand(n, seen)).collect() };
        DagTree { id, repeated, needs }
    }
}

/// 남은 이슈는 모두 남은 선행 이슈가 있으므로, 따라가면 반드시 지나온 곳으로 돌아온다.
fn cycle_path(
    needs: &BTreeMap<IssueId, BTreeSet<IssueId>>,
    waiting: &BTreeMap<IssueId, usize>,
    start: IssueId,
) -> Vec<IssueId> {
    let mut path = vec![start];
    let mut at = start;
    while let Some(next) = needs.get(&at).and_then(|n| n.iter().find(|id| waiting.contains_key(id))) {
        let found = path.iter().position(|id| id == next);
        path.push(*next);
        if let Some(begin) = found {
            return path.split_off(begin);
        }
        at = *next;
    }
    path
}
