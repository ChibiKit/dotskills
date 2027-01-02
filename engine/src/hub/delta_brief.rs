//! Stable spec prefix and a bounded, resumable page of events.
use super::{error::*, recall, store::HubStore, types::*};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

pub(super) fn build(s: &HubStore, root: &Path, id: IssueId, since: Option<i64>, with_recall: bool) -> HubResult<Value> {
    let issue = s.get_issue(id)?;
    let mut prefix = Value::Null;
    if let Some(spec_id) = issue.spec_id {
        let spec = s.get_spec(spec_id)?;
        let rules = s
            .list_spec_nodes(spec_id)?
            .into_iter()
            .filter(|n| !n.superseded && matches!(n.kind, NodeKind::Constraint | NodeKind::Invariant))
            .map(|n| (n.title, n.body))
            .collect::<Vec<_>>();
        let hash = Sha256::digest(json!([spec_id, spec.version, spec.north_star, rules]).to_string());
        prefix = json!({"id":spec_id,"version":spec.version,"hash":format!("{hash:x}"),"goal":spec.north_star.chars().take(80).collect::<String>(),"rules":rules});
        if prefix.to_string().len() > 500 {
            prefix["rules"] = json!({"count":rules.len(),"truncated":true});
        }
    }
    let start = match since {
        Some(n) if n < 0 => return Err(HubError::invalid("negative cursor")),
        Some(n) => n,
        None => s.conn.query_row(
            "SELECT coalesce(max(seq),0) FROM events WHERE issue_id=? AND kind='checkpoint'",
            [id],
            |r| r.get(0),
        )?,
    };
    let mut out = json!({"spec_prefix":prefix,"issue":id,"owns":issue.owns,"verifyCmd":issue.verify_cmd,"since":start,"cursor":start,"events":[],"more":false});
    if out.to_string().len() > 1400 {
        return Err(HubError::invalid("ownership exceeds delta budget; request full brief"));
    }
    let mut stmt = s
        .conn
        .prepare("SELECT seq,kind,summary FROM events WHERE issue_id=? AND seq>? ORDER BY seq LIMIT 32")?;
    let mut rows = stmt.query(rusqlite::params![id, start])?;
    while let Some(r) = rows.next()? {
        let seq: i64 = r.get(0)?;
        let mut event = json!([
            seq,
            r.get::<_, String>(1)?.chars().take(48).collect::<String>(),
            r.get::<_, String>(2)?.chars().take(80).collect::<String>()
        ]);
        if event.to_string().len() > 500 {
            event = json!([seq, "oversize", "See full event by sequence"]);
        }
        if out.to_string().len() + event.to_string().len() > 1950 {
            out["more"] = json!(true);
            break;
        }
        out["events"].as_array_mut().unwrap().push(event);
        out["cursor"] = json!(seq);
    }
    if out["events"].as_array().unwrap().len() == 32 {
        out["more"] = json!(true)
    }
    if with_recall {
        out["recall"] = json!([]);
        for hit in recall::search(s, root, &issue.title, 3)? {
            if out.to_string().len() + hit.to_string().len() > 1999 {
                break;
            }
            out["recall"].as_array_mut().unwrap().push(hit);
        }
    }
    Ok(out)
}
