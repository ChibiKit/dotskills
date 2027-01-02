//! 대화가 압축되기 직전의 작업 상태. 새 표 없이 `events` 에 `checkpoint` 한 줄로 남기고, 브리프가 가장 최근 것 하나를 돌려준다.
use super::{
    brief::{self, BriefTarget},
    settings::Settings,
    sql::*,
    store::{HubStore, NewEvent},
    types::*,
    workflow::{fingerprint::TreePrint, freshness::{SpecBasis, SyncV1}},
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
    /// `--auto` 로 남길 때만 있다. 훅(`hub guard-check`)은 이것이 있는 기록만 증거로 본다.
    pub evidence: Option<TreePrint>,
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
            evidence: None,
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
            if let Some(print) = &tree.evidence {
                let spec = issue.spec_id.map(|id| SpecBasis::of(tx, &spec(tx, id)?)).transpose()?;
                payload["syncV1"] = json!(SyncV1 { spec, tree: print.clone() });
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
    Ok(found.map(|event| {
        let mut restored = match (Note::of(&event.payload), event.payload) {
            (Note::Written, payload) => payload,
            (Note::Blank, mut payload) => {
                payload["note"] = json!(event.summary);
                payload
            }
            (Note::Unreadable, payload) => json!({ "note": event.summary, "payload": payload }),
        };
        // 훅이 견주는 지문이다. 에이전트가 읽을 지시가 아니므로 브리프의 자리를 쓰지 않는다.
        if let Some(fields) = restored.as_object_mut() {
            fields.remove("syncV1");
        }
        restored["createdAt"] = json!(event.created_at);
        restored
    }))
}

/// 체크포인트의 메모. `hub event --kind checkpoint` 로 손수 남긴 기록은 메모 대신 이벤트의 글만 있을 수 있다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Note {
    /// 적어 둔 메모. `hub checkpoint` 가 남긴 것이면 비어 있어도 비었다는 뜻이다.
    Written,
    /// 손수 남긴 객체에 메모가 없다. 이벤트의 글로 채운다.
    Blank,
    /// 객체가 아니거나 메모가 글이 아니다. 원본을 통째로 남긴다.
    Unreadable,
}

impl Note {
    fn of(payload: &Value) -> Self {
        let Some(fields) = payload.as_object() else { return Self::Unreadable };
        // 손으로는 적지 않는 지시의 해시가 명령이 남긴 기록을 가른다. 칸만 있고 해시가 아니면 손수 남긴 것이다.
        let by_command = fields.get("briefHash").and_then(Value::as_str).is_some_and(brief::is_hash);
        match fields.get("note") {
            Some(Value::String(note)) if by_command || !note.trim().is_empty() => Self::Written,
            None | Some(Value::Null | Value::String(_)) => Self::Blank,
            Some(Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_)) => Self::Unreadable,
        }
    }
}
