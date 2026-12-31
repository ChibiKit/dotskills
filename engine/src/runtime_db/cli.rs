use super::{RuntimeDb, UnixSeconds};
use std::path::Path;

fn execute(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let [dir, command, rest @ ..] = args else {
        return Err("usage: runtime DIR get|set|del|receipt|has-receipt|list-receipts|delete-session-receipts|prune|stats ...".into());
    };
    let mut db = RuntimeDb::open(Path::new(dir))?;
    let expiry = |tail: &[String]| tail.first().map(|v| v.parse().map(UnixSeconds)).transpose();
    match (command.as_str(), rest) {
        ("get", [ns, key]) => println!("{}", serde_json::to_string(&db.get(ns, key)?)?),
        ("set", [ns, key, value, tail @ ..]) if tail.len() <= 1 => {
            db.set(ns, key, value, expiry(tail)?)?
        }
        ("del", [ns, key]) => println!("{}", db.del(ns, key)?),
        ("receipt", [session, kind, key, payload, tail @ ..]) if tail.len() <= 1 => {
            db.receipt(session, kind, key, payload, expiry(tail)?)?
        }
        ("has-receipt", [session, kind, key]) => {
            println!("{}", db.has_receipt(session, kind, key)?)
        }
        ("list-receipts", [session]) => {
            println!("{}", serde_json::to_string(&db.list_receipts(session)?)?)
        }
        ("delete-session-receipts", [session]) => {
            println!("{}", db.delete_session_receipts(session)?)
        }
        ("prune", []) => {
            let removed = db.prune_expired()?;
            db.incremental_vacuum()?;
            println!("{removed}");
        }
        ("stats", []) => {
            let counts = db.0.query_row(
                "SELECT (SELECT count(*) FROM kv_state),(SELECT count(*) FROM receipts)",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )?;
            println!(
                "{}",
                serde_json::json!({"kv_state":counts.0,"receipts":counts.1})
            );
        }
        _ => return Err("invalid runtime arguments (optional expiry is Unix seconds)".into()),
    }
    Ok(())
}

pub fn run(args: &[String]) -> i32 {
    match super::with_budget(|| execute(args)) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("runtime: {e}");
            1
        }
    }
}
