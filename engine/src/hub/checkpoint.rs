//! 대화가 압축되기 직전의 작업 상태. 새 표 없이 `events` 에 `checkpoint` 한 줄로 남기고, 브리프가 가장 최근 것 하나를 돌려준다.
use super::{
    brief::{self, BriefTarget},
    settings::Settings,
    sql::*,
    store::{HubStore, NewEvent},
    types::*,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::Path, process::Command};

const KIND: &str = "checkpoint";

/// 지금 커밋과 커밋하지 않은 파일.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Worktree {
    pub head_sha: String,
    /// `git status --short` 의 줄 그대로.
    pub dirty_files: Vec<String>,
}

impl Worktree {
    /// git 저장소가 아니거나 git 이 없으면 빈 값이다. 체크포인트는 그래도 남아야 한다.
    pub fn capture(root: &Path) -> Self {
        let git = |args: &[&str]| {
            let command = Command::new("git").arg("-C").arg(root).args(["--no-optional-locks", "-c", "core.quotepath=false"]).args(args).output();
            let done = command.ok().filter(|out| out.status.success());
            done.map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default()
        };
        Self {
            head_sha: git(&["rev-parse", "--short", "HEAD"]).trim().to_owned(),
            dirty_files: git(&["status", "--short"]).lines().map(str::to_owned).collect(),
        }
    }
}

impl HubStore {
    pub fn add_checkpoint(&mut self, target: BriefTarget<'_>, tree: &Worktree, note: &str, agent: &str) -> HubResult<Event> {
        self.write(|tx| {
            let issue = issue(tx, brief::resolve(tx, target)?)?;
            let kept = tree.dirty_files.len().min(Settings::of(tx).checkpoint_files());
            let mut payload = json!({
                "issueId": issue.id, "headSha": tree.head_sha, "dirtyFiles": tree.dirty_files[..kept],
                "note": note, "agent": agent, "briefHash": brief::current_hash(tx, &issue)?,
            });
            if kept < tree.dirty_files.len() {
                payload["dirtyFilesOmitted"] = json!(tree.dirty_files.len() - kept);
            }
            let head = if tree.head_sha.is_empty() { "no commit" } else { &tree.head_sha };
            let mut summary = format!("{head}, {} changed files", tree.dirty_files.len());
            if !note.is_empty() {
                summary = format!("{note} ({summary})");
            }
            insert_event(
                tx,
                &NewEvent {
                    agent: agent.into(),
                    kind: KIND.into(),
                    summary,
                    issue_id: Some(issue.id),
                    spec_id: issue.spec_id,
                    payload,
                    created_at: None,
                },
            )
        })
    }
}

/// 이슈의 가장 최근 체크포인트와 그 시각.
pub(super) fn latest(conn: &Connection, id: IssueId) -> HubResult<Option<Value>> {
    let sql = "SELECT * FROM events WHERE issue_id=?1 AND kind=?2 ORDER BY seq DESC LIMIT 1";
    let found = conn.query_row(sql, rusqlite::params![id, KIND], event_row).optional()?;
    // `hub event --kind checkpoint` 로 손수 남긴 기록은 객체가 아닐 수 있다.
    Ok(found.map(|event| match event.payload {
        Value::Object(mut payload) => {
            payload.insert("createdAt".into(), json!(event.created_at));
            payload.into()
        }
        other => json!({ "note": event.summary, "payload": other, "createdAt": event.created_at }),
    }))
}
