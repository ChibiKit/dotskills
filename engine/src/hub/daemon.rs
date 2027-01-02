//! Durable SSE wakeups share the status event's transaction and replay cursor.
use super::{error::*, scheduler, types::*};
use rusqlite::Connection;
use serde_json::Value;
use std::path::Path;

pub(super) fn install(conn: &Connection) -> HubResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS event_deliveries(
 event_seq INTEGER PRIMARY KEY REFERENCES events(seq) ON DELETE CASCADE,
 payload_json TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS enqueue_wakeup AFTER INSERT ON events
 WHEN new.kind='issue.status' AND json_extract(new.payload_json,'$.to') IN ('Done','R2Pass')
 BEGIN INSERT INTO event_deliveries VALUES(new.seq,new.payload_json); END;",
    )?;
    Ok(())
}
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
