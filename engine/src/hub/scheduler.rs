//! Rank ready work inside the same immediate transaction that acquires ownership.
use super::{error::*, sql, store::HubStore, types::*};
use rusqlite::{params, Connection};
use serde_json::json;
use std::{collections::HashMap, path::Path};

fn disjoint(a: &PathPattern, b: &PathPattern) -> bool {
    fn key(p: &PathPattern) -> &str {
        p.as_str().split('/').next().unwrap_or_default()
    }
    let (a, b) = (key(a), key(b));
    let plain = |s: &str| s.is_ascii() && !s.contains(['*', '?', '[', '{', ':']);
    plain(a) && plain(b) && !a.eq_ignore_ascii_case(b)
}

pub(super) fn ready(
    tx: &Connection,
    spec: Option<SpecId>,
    srpt: bool,
    after: Option<IssueId>,
    root: &Path,
) -> HubResult<Vec<IssueId>> {
    let held = sql::claims(tx, None, true)?;
    let mut downstream = HashMap::<IssueId, i32>::new();
    let mut candidates = Vec::new();
    let mut query = tx.prepare_cached(
        "SELECT id,spec_id,status,priority,owns_json,needs_json,assignee
         FROM issues WHERE status IN ('Todo','R1Fix') ORDER BY rowid",
    )?;
    let mut rows = query.query([])?;
    let mut done =
        tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM issues WHERE id=? AND status IN ('Done','R2Pass'))")?;
    while let Some(row) = rows.next()? {
        let needs: Vec<IssueId> = sql::from_text(row, "needs_json")?;
        for n in &needs {
            *downstream.entry(*n).or_default() += 1;
        }
        if spec.is_some() && row.get::<_, Option<SpecId>>(1)? != spec || after.is_some_and(|id| !needs.contains(&id)) {
            continue;
        }
        let id: IssueId = row.get(0)?;
        if held.iter().any(|c| c.issue_id == id && c.mode == ClaimMode::Own) {
            continue;
        }
        let mut blocked = false;
        for n in needs {
            if !done.query_row([n], |r| r.get::<_, bool>(0))? {
                blocked = true;
                break;
            }
        }
        if blocked {
            continue;
        }
        let owns: Vec<PathPattern> = sql::from_text(row, "owns_json")?;
        if owns.is_empty()
            && row.get::<_, IssueStatus>(2)? == IssueStatus::R1Fix
            && !row.get::<_, String>(6)?.is_empty()
        {
            continue;
        }
        if held.iter().filter(|c| c.mode == ClaimMode::Own).any(|c| {
            owns.iter()
                .any(|p| !disjoint(p, &c.pattern) && c.pattern.overlaps_in(p, |x| root.join(x).is_dir()))
        }) {
            continue;
        }
        let rank = match row.get::<_, IssuePriority>(3)? {
            IssuePriority::P0 => 0,
            IssuePriority::P1 => 1,
            IssuePriority::P2 => 2,
            IssuePriority::P3 => 3,
        };
        let stage = if row.get::<_, IssueStatus>(2)? == IssueStatus::R1Fix {
            1
        } else {
            3
        };
        candidates.push((id, rank * 100, stage * 10 + owns.len().clamp(1, 20) as i32));
    }
    candidates.sort_by_key(|(id, rank, rest)| {
        rank + if srpt {
            rest - (downstream.get(id).copied().unwrap_or_default() * 3).min(15)
        } else {
            0
        }
    });
    Ok(candidates.into_iter().map(|(id, ..)| id).collect())
}

pub(super) fn next(
    store: &mut HubStore,
    spec: Option<SpecId>,
    srpt: bool,
    agent: Option<&str>,
) -> HubResult<Option<Issue>> {
    let root = store
        .path()
        .parent()
        .and_then(Path::parent)
        .unwrap_or(Path::new("."))
        .to_owned();
    let commits = store.commits();
    let choose = |tx: &Connection| -> HubResult<Option<Issue>> {
        let Some(id) = ready(tx, spec, srpt, None, &root)?.first().copied() else {
            return Ok(None);
        };
        let mut issue = sql::issue(tx, id)?;
        if let Some(agent) = agent {
            sql::required("agent", agent)?;
            issue = sql::edit_issue(
                tx,
                issue,
                &super::store::IssuePatch {
                    assignee: Some(agent.into()),
                    ..Default::default()
                },
                agent,
            )?;
            if issue.status == IssueStatus::Todo {
                issue = sql::move_issue(tx, issue, IssueStatus::InProgress, agent, &commits)?;
            }
            for p in &issue.owns {
                tx.execute(
                    "INSERT INTO claims(issue_id,agent,pattern,mode,claimed_at) VALUES(?,?,?,'own',?)",
                    params![id, agent, p.as_str(), issue.updated_at],
                )?;
            }
            sql::log(
                tx,
                Some(id),
                issue.spec_id,
                agent,
                "issue.claimed",
                &issue.title,
                json!({"owns":issue.owns}),
            )?;
        }
        Ok(Some(issue))
    };
    if agent.is_some() {
        store.write(choose)
    } else {
        store.read(choose)
    }
}
