//! Durable SSE wakeups share the status event's transaction and replay cursor.
use super::{error::*, scheduler, types::*};
use rusqlite::Connection;
use serde_json::Value;
use std::path::Path;

pub(super) fn wake(tx: &Connection, issue: &Issue, payload: &mut Value) -> HubResult<()> {
    if matches!(issue.status, IssueStatus::Done | IssueStatus::R2Pass) {
        let root = tx
            .path()
            .map(Path::new)
            .and_then(Path::parent)
            .and_then(Path::parent)
            .unwrap_or(Path::new("."));
        payload["unblocked"] = serde_json::json!(scheduler::ready(tx, None, true, Some(issue.id), root)?);
    }
    Ok(())
}
