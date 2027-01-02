//! 막힌 뒤 고치는 두 명령. 쓰기와 검사는 모두 `update_issue_with_brief` 가 하고, 읽고 온 지시의 해시 없이는 받지 않는다.
use super::reader::BriefHash;
use crate::hub::{
    store::{HubStore, IssuePatch},
    types::*,
};

/// 이슈를 명세에 잇거나 다른 명세로 바꾼다.
pub fn link_spec(store: &mut HubStore, issue: IssueId, spec: SpecId, seen: &BriefHash, agent: &str) -> HubResult<Issue> {
    let patch = IssuePatch { spec_id: Some(Some(spec)), ..IssuePatch::default() };
    store.update_issue_with_brief(issue, &patch, agent, Some(seen.as_str()))
}

/// 소유 범위를 통째로 바꾼다. 비우면 겹침을 볼 수 없으므로 받지 않는다.
pub fn set_owns(store: &mut HubStore, issue: IssueId, owns: Vec<String>, seen: &BriefHash, agent: &str) -> HubResult<Issue> {
    if owns.is_empty() {
        return Err(HubError::invalid("--owns needs at least one path"));
    }
    let patch = IssuePatch { owns: Some(owns), ..IssuePatch::default() };
    store.update_issue_with_brief(issue, &patch, agent, Some(seen.as_str()))
}
