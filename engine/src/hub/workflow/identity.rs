//! 이 호출이 어느 이슈의 일인가. 위의 신호가 잘못되었거나 서로 다르면 아래 신호로 내려가지 않고 막는다.
use super::{
    fingerprint::Tree,
    input::{Dispatch, Role},
    policy::{Case, Reason},
    reader::{self, Board},
    shell::DYNAMIC,
};
use crate::hub::types::*;
use rusqlite::Connection;

/// 글 속에서 홀로 선 `HUB-숫자`. 잘못된 번호는 적힌 글 그대로 준다.
fn tokens(text: &str) -> Vec<(usize, Result<IssueId, String>)> {
    const PREFIX: &str = "HUB-";
    let bytes = text.as_bytes();
    let word = |at: usize| bytes.get(at).is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_');
    let mut found = Vec::new();
    for at in 0..bytes.len() {
        let digits = at + PREFIX.len();
        let named = bytes.get(at..digits).is_some_and(|head| head.eq_ignore_ascii_case(PREFIX.as_bytes()));
        if !named || (at > 0 && word(at - 1)) {
            continue;
        }
        let end = digits + bytes[digits..].iter().take_while(|b| b.is_ascii_digit()).count();
        if end > digits && !word(end) {
            let id = text[at..end].to_ascii_uppercase();
            found.push((at, id.parse().map_err(|_| id)));
        }
    }
    found
}

/// 후보가 하나면 그것. 없으면 `None`.
fn single(mut ids: Vec<IssueId>) -> Result<Option<IssueId>, Reason> {
    ids.sort_unstable();
    ids.dedup();
    match ids.as_slice() {
        [] => Ok(None),
        [id] => Ok(Some(*id)),
        _ => Err(Reason::Ambiguous { candidates: ids }),
    }
}

fn given(text: &str) -> Result<IssueId, Reason> {
    text.trim().parse().map_err(|_| Reason::BadIssue)
}

/// 작업 지시의 첫 줄. 인용과 코드 블록은 지시가 아니다.
fn heading(brief: &str) -> Option<&str> {
    let mut fenced = false;
    brief.lines().map(str::trim).find(|line| {
        let fence = line.starts_with("```") || line.starts_with("~~~");
        fenced ^= fence;
        !fence && !fenced && !line.is_empty() && !line.starts_with('>')
    })
}

/// 따옴표 안, 부모·예시라는 말 뒤, 값을 모르는 자리 뒤의 번호는 이 일의 이슈가 아니다.
fn own_part(line: &str) -> String {
    const OTHERS: &[&str] = &["parent", "부모", "상위", "example", "e.g.", "예시", "예:"];
    let line = line.split(DYNAMIC).next().unwrap_or_default();
    let lower = line.to_lowercase();
    // 소문자로 바꾸면 길이가 달라지는 글자가 있어, 그때는 줄 전체를 쓰지 않는다.
    let cut = OTHERS.iter().filter_map(|word| lower.find(word)).min().unwrap_or(line.len());
    let line = if lower.len() == line.len() || cut == line.len() { line.get(..cut).unwrap_or_default() } else { "" };
    let mut quote = None;
    let mut out = String::new();
    let mut before = ' ';
    for c in line.chars() {
        match quote {
            Some(end) if c == end => quote = None,
            Some(_) => {}
            None => {
                quote = match c {
                    '"' | '`' => Some(c),
                    // `don't` 의 것은 따옴표가 아니다.
                    '\'' if !before.is_alphanumeric() => Some('\''),
                    '“' => Some('”'),
                    '‘' => Some('’'),
                    '「' => Some('」'),
                    _ => None,
                };
                if quote.is_none() {
                    out.push(c);
                }
            }
        }
        before = c;
    }
    // 닫히지 않은 따옴표 뒤는 읽지 않은 채로 둔다.
    out
}

impl Dispatch {
    /// 위임은 환경변수나 브랜치로 짐작하지 않는다.
    pub(super) fn issue(&self) -> Result<IssueId, Reason> {
        let mut ids: Vec<IssueId> = self.ticket.iter().map(|text| given(text)).collect::<Result<_, _>>()?;
        for (_, token) in heading(&self.brief).map(own_part).iter().flat_map(|line| tokens(line)) {
            ids.push(token.map_err(|_| Reason::BadIssue)?);
        }
        single(ids)?.ok_or(Reason::NoIssue)
    }

    /// 첫 줄의 `role=review`. 적지 않으면 구현이다.
    pub(super) fn role(&self) -> Role {
        let line = heading(&self.brief).unwrap_or_default().to_lowercase();
        let named = line.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '[' | ']' | '(' | ')')).find_map(|word| word.strip_prefix("role="));
        named.and_then(Role::parse).unwrap_or_default()
    }
}

fn overlaps(case: &Case<'_>, owns: &[PathPattern], path: &PathPattern) -> bool {
    owns.iter().any(|own| own.overlaps_in(path, |dir| case.root.join(dir).is_dir()))
}

/// 담당자와 대상 경로가 모두 맞는, 진행 중인 이슈들.
fn candidates(case: &Case<'_>, board: &Board, tree: Option<&Tree>) -> Vec<IssueId> {
    let agent = case.request.agent.as_deref().map(str::trim).filter(|agent| !agent.is_empty());
    let fits = |owns: &[PathPattern]| {
        if owns.is_empty() {
            true
        } else if case.placed.paths.is_empty() {
            let changed = tree.map(|tree| tree.changed.as_slice()).unwrap_or_default();
            changed.is_empty() || changed.iter().any(|path| overlaps(case, owns, path))
        } else {
            case.placed.paths.iter().all(|path| overlaps(case, owns, path))
        }
    };
    let assigned = |assignee: &str| assignee.is_empty() || agent.is_none_or(|agent| agent == assignee);
    board.open.iter().filter(|open| assigned(&open.assignee) && fits(&open.owns)).map(|open| open.id).collect()
}

pub(super) fn identify(conn: &Connection, case: &Case<'_>, board: &Board) -> HubResult<Result<IssueId, Reason>> {
    if let Some(dispatch) = case.dispatch {
        return Ok(dispatch.issue());
    }
    let explicit = [case.request.issue_id.as_deref(), case.env_issue].into_iter().flatten().map(given).collect::<Result<_, _>>();
    match explicit.and_then(single) {
        Ok(None) => {}
        Ok(Some(id)) => return Ok(Ok(id)),
        Err(reason) => return Ok(Err(reason)),
    }
    if let Some(session) = case.request.session_id.as_deref().filter(|id| !id.trim().is_empty()) {
        let held = board.owns.iter().filter(|claim| claim.agent == session).map(|claim| claim.issue_id).collect();
        match single(held) {
            Ok(None) => {}
            Ok(Some(id)) => return Ok(Ok(id)),
            Err(reason) => return Ok(Err(reason)),
        }
        if let Some(id) = reader::checkpointed_by(conn, session, case.ends_turn())? {
            return Ok(Ok(id));
        }
    }
    let branch = case.repo.and_then(|repo| repo.branch()).unwrap_or_default();
    let named = tokens(&branch).into_iter().map(|(_, token)| token.map_err(|_| Reason::BadIssue)).collect::<Result<_, _>>();
    match named.and_then(single) {
        Ok(None) => {}
        Ok(Some(id)) => return Ok(Ok(id)),
        Err(reason) => return Ok(Err(reason)),
    }
    match single(candidates(case, board, case.basis.tree())) {
        Ok(None) => {}
        Ok(Some(id)) => return Ok(Ok(id)),
        Err(reason) => return Ok(Err(reason)),
    }
    // 완료하며 상태를 옮겼으면 진행 중인 이슈가 없다. 이 작업 트리가 마지막으로 남긴 기록을 따른다.
    if case.ends_turn() {
        if let Some(repo) = case.repo {
            if let Some(id) = reader::checkpointed_in(conn, &repo.worktree())? {
                return Ok(Ok(id));
            }
        }
    }
    Ok(Err(Reason::NoIssue))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dispatch(brief: &str) -> Result<IssueId, Reason> {
        Dispatch { ticket: None, brief: brief.into() }.issue()
    }

    fn id(text: &str) -> IssueId {
        text.parse().unwrap()
    }

    #[test]
    fn reads_only_the_ticket_named_first() {
        for good in ["HUB-42 구현", "\n\n[HUB-42 · SPEC-7] x\nHUB-5 참고", "TASK: hub-42", "> HUB-1\nHUB-42", "```\nHUB-1\n```\nHUB-42", "HUB-42 (parent HUB-1)", "HUB-42, HUB-42", "HUB-42 \"HUB-7\" 처럼", "don't stop HUB-42"] {
            assert_eq!(dispatch(good), Ok(id("HUB-42")), "{good}");
        }
        for none in ["", "fix it\nHUB-42", "task_42", "Parent HUB-42", "예: HUB-42", "'HUB-42'", "`HUB-42`", "XHUB-42", "HUB-42x", "\u{1} HUB-42"] {
            assert_eq!(dispatch(none), Err(Reason::NoIssue), "{none:?}");
        }
        assert_eq!(dispatch("HUB-2 HUB-1"), Err(Reason::Ambiguous { candidates: vec![id("HUB-1"), id("HUB-2")] }));
        assert_eq!(dispatch("HUB-007"), Err(Reason::BadIssue));
        let both = Dispatch { ticket: Some("HUB-3".into()), brief: "HUB-4 x".into() };
        assert!(matches!(both.issue(), Err(Reason::Ambiguous { .. })));
        assert_eq!(Dispatch { ticket: Some("HUB-x".into()), brief: "HUB-4".into() }.issue(), Err(Reason::BadIssue));
    }

    #[test]
    fn reads_the_role_from_the_first_line() {
        let role = |brief: &str| Dispatch { ticket: None, brief: brief.into() }.role();
        assert_eq!(role("HUB-1 [role=review]"), Role::Review);
        assert_eq!((role("HUB-1 role=boss"), role("HUB-1\nrole=qa")), (Role::Implement, Role::Implement));
    }

    #[test]
    fn a_branch_may_name_several() {
        let ids = |branch: &str| tokens(branch).into_iter().filter_map(|(_, token)| token.ok()).collect::<Vec<_>>();
        assert_eq!(ids("feat/hub-12-x"), [id("HUB-12")]);
        assert_eq!(ids("HUB-1/HUB-2"), [id("HUB-1"), id("HUB-2")]);
        assert!(ids("feat/github-12 v210-hub-workflow 한글hub-").is_empty());
    }
}
