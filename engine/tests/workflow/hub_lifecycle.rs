//! 오래 켜 둔 서버: 표는 켤 때 한 번만 준비하고, 실패한 만들기는 통째로 되돌리며, 기한이 지난 답은 바로 잊는다.
use super::hub_server::{next_event, Reply, Server};
use rusqlite::Connection;
use serde_json::{json, Value};

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn keyed(server: &Server, path: &str, key: &str, body: &Value) -> Reply {
    server.send("POST", path, &format!("X-Dotskills-Token: {}\r\nIdempotency-Key: {key}\r\n", server.token), &body.to_string())
}

#[test]
fn requests_do_not_run_the_table_definitions_again() {
    let server = Server::new();
    let db = server.db();
    db.execute_batch("DROP TABLE idempotency").unwrap();
    server.get("/api/specs").data();
    server.issue("one");
    assert_eq!(count(&db, "SELECT count(*) FROM sqlite_master WHERE name='idempotency'"), 0, "요청이 표를 다시 만들었다");
}

/// 서버가 도는 사이 다른 엔진이 파일을 새 판으로 올렸으면 옛 규칙으로 쓰지 않는다.
#[test]
fn a_file_upgraded_while_serving_is_refused() {
    let server = Server::new();
    server.issue("one");
    server.db().execute("UPDATE hub_meta SET value='3' WHERE key='schema_version'", []).unwrap();
    assert_eq!(server.post("/api/issues", json!({ "title": "two", "goal": "g" })).status, 500);
    assert_eq!(count(&server.db(), "SELECT count(*) FROM issues"), 1);
}

#[test]
fn a_failed_answer_record_undoes_the_creation() {
    let server = Server::new();
    let db = server.db();
    server.issue("before");
    db.execute_batch(
        "INSERT INTO idempotency VALUES('kept','r','{}','2999-01-01T00:00:00.000Z');
         CREATE TRIGGER broken BEFORE INSERT ON idempotency BEGIN SELECT RAISE(ABORT,'disk trouble'); END;",
    )
    .unwrap();
    let rows = || ["issues", "events", "idempotency"].map(|table| count(&db, &format!("SELECT count(*) FROM {table}")));
    let before = rows();
    let body = json!({ "title": "Pay", "goal": "g" });
    assert_eq!(keyed(&server, "/api/issues", "k", &body).status, 500);
    assert_eq!(rows(), before, "실패한 요청이 행을 남겼다");

    db.execute_batch("DROP TRIGGER broken").unwrap();
    keyed(&server, "/api/issues", "k", &body).data();
    assert_eq!(rows()[0], before[0] + 1);
}

/// 거절하면서 새 판으로 남긴 편집은 함께 되돌려지지 않는다. 알려 준 판이 실제로 있어야 다시 읽고 이어 쓴다.
#[test]
fn a_refused_revision_with_a_key_names_a_version_that_exists() {
    let server = Server::new();
    server.post("/api/specs", json!({ "title": "Checkout", "northStar": "Once" })).data();
    let block = server.post("/api/specs/SPEC-1/nodes", json!({ "kind": "Goal", "title": "Mine", "body": "b" })).data();
    let id = block["id"].as_str().unwrap();
    server.patch(&format!("/api/nodes/{id}"), json!({ "title": "Theirs" })).data();
    let body = json!({ "note": "n", "updateNodes": [{ "id": id, "title": "Lost" }], "baseVersion": 1 });
    let error = keyed(&server, "/api/specs/SPEC-1/revise", "k", &body).fails(409, "STALE_BRIEF");
    let now = server.get("/api/specs/SPEC-1").data();
    assert_eq!((&error["currentVersion"], &now["nodes"][0]["title"]), (&now["spec"]["version"], &json!("Theirs")));
    assert_eq!(now["spec"]["version"], 2);
}

#[test]
fn an_expired_answer_is_forgotten_when_it_is_asked_for() {
    let server = Server::new();
    let body = json!({ "title": "Pay", "goal": "g" });
    let first = keyed(&server, "/api/issues", "k", &body).data();
    let age = |days: i64| {
        let at = chrono::Utc::now() - chrono::Duration::days(days) + chrono::Duration::minutes(1);
        server.db().execute("UPDATE idempotency SET created_at=?1", [at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)]).unwrap();
    };
    age(7);
    assert_eq!(keyed(&server, "/api/issues", "k", &body).data(), first, "7일이 되기 전에는 처음의 답");
    age(8);
    let second = keyed(&server, "/api/issues", "k", &body).data();
    assert_ne!(second["id"], first["id"], "7일이 지났으면 새 요청");
    age(8);
    // 기한이 지난 키는 다른 요청에도 쓸 수 있다.
    keyed(&server, "/api/issues", "k", &json!({ "title": "Other", "goal": "g" })).data();
}

#[test]
fn a_stream_without_a_cursor_starts_near_the_end() {
    const TOTAL: i64 = 700;
    let server = Server::new();
    let db = server.db();
    db.execute_batch("BEGIN").unwrap();
    for _ in 0..TOTAL {
        db.execute("INSERT INTO events(agent,kind,summary,created_at) VALUES('qa','agent.log','s','t')", []).unwrap();
    }
    db.execute_batch("COMMIT").unwrap();
    assert_eq!(next_event(&mut server.subscribe("", "")).0, TOTAL - 255, "위치를 밝히지 않으면 최근 256건부터");
    assert_eq!(next_event(&mut server.subscribe("?sinceSeq=0", "")).0, 1, "밝히면 그 뒤를 모두");
    assert_eq!(next_event(&mut server.subscribe("", "Last-Event-ID: 2\r\n")).0, 3);
}

/// 자주 찾는 열에는 색인이 있고 실제로 쓰인다. 색인이 없던 파일도 다시 열면 생기고 행은 그대로다.
#[test]
fn common_lookups_use_an_index_even_in_an_older_file() {
    let mut server = Server::new();
    server.issue("one");
    let db = server.db();
    let names: Vec<String> = {
        let mut query = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").unwrap();
        let names = query.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        names
    };
    for name in &names {
        db.execute_batch(&format!("DROP INDEX {name}")).unwrap();
    }
    let rows = || ["issues", "events", "stamps"].map(|table| count(&db, &format!("SELECT count(*) FROM {table}")));
    let before = rows();
    drop(server.handle.take());
    server.cli(&["spec", "list"]);
    for (sql, index) in [
        ("SELECT * FROM events WHERE issue_id='HUB-1' ORDER BY seq DESC LIMIT 200", "events_issue"),
        ("SELECT * FROM events WHERE spec_id='SPEC-1'", "events_spec"),
        ("SELECT * FROM stamps WHERE issue_id='HUB-1' ORDER BY id", "stamps_issue"),
        ("SELECT * FROM issues WHERE status='Todo' ORDER BY rowid", "issues_status"),
        ("SELECT * FROM issues WHERE spec_id='SPEC-1' ORDER BY rowid", "issues_spec"),
        ("SELECT * FROM issues WHERE parent_id='HUB-1'", "issues_parent"),
    ] {
        // 새 연결이어야 새 색인을 안다. `EXPLAIN` 은 표가 바뀌었는지 확인하지 않는다.
        let plan: String = server.db().query_row(&format!("EXPLAIN QUERY PLAN {sql}"), [], |r| r.get(3)).unwrap();
        assert!(plan.contains(index), "{sql}: {plan}");
    }
    assert_eq!(rows(), before);
    assert_eq!(db.query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |r| r.get::<_, String>(0)).unwrap(), "2");
}
