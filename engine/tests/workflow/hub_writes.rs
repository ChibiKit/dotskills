//! 함께 쓰는 허브: 본 것과 달라진 블록에는 쓰지 않고(`baseVersion`·`baseNodes`), 같은 키의 재전송은 서버를 다시 켜도 한 번만 만든다.
use super::hub_server::{id, Reply, Server};
use dotskills::hub::server::{start, ServerConfig};
use serde_json::{json, Value};
use std::{sync::Barrier, thread};

fn spec(server: &Server) -> String {
    id(&server.post("/api/specs", json!({ "title": "Checkout", "northStar": "Nobody pays twice" })).data())
}

fn node(server: &Server, spec: &str, title: &str) -> String {
    id(&server.post(&format!("/api/specs/{spec}/nodes"), json!({ "kind": "Requirement", "title": title, "body": "b" })).data())
}

fn read(server: &Server, spec: &str) -> Value {
    server.get(&format!("/api/specs/{spec}")).data()
}

/// 화면이 쓰기에 붙이는 값: 읽은 판과 블록마다의 `updatedAt`.
fn based_on(seen: &Value, mut body: Value) -> Value {
    body["baseVersion"] = seen["spec"]["version"].clone();
    body["baseNodes"] = seen["nodes"].as_array().unwrap().iter().map(|node| (node["id"].as_str().unwrap().to_owned(), node["updatedAt"].clone())).collect();
    body
}

fn delete(server: &Server, node: &str, body: &Value) -> Reply {
    server.send("DELETE", &format!("/api/nodes/{node}"), &format!("X-Dotskills-Token: {}\r\n", server.token), &body.to_string())
}

fn keyed(server: &Server, path: &str, key: &str, body: &Value) -> Reply {
    server.send("POST", path, &format!("X-Dotskills-Token: {}\r\nIdempotency-Key: {key}\r\n", server.token), &body.to_string())
}

fn titles(seen: &Value) -> Vec<&str> {
    seen["nodes"].as_array().unwrap().iter().map(|node| node["title"].as_str().unwrap()).collect()
}

/// 판을 밝히지 않은 초안 편집은 판을 올리지 않는다. 그래도 그 편집을 보지 못한 쓰기는 거절하고, 다시 읽으면 받는다.
#[test]
fn u10_a_versionless_draft_edit_is_not_overwritten() {
    for with_nodes in [true, false] {
        let server = Server::new();
        let spec = spec(&server);
        let (first, other) = (node(&server, &spec, "First wording"), node(&server, &spec, "Other"));
        server.patch(&format!("/api/specs/{spec}"), json!({ "title": "Recorded" })).data();
        let path = format!("/api/nodes/{first}");
        let seen = read(&server, &spec);
        let mine = |seen: &Value| if with_nodes { based_on(seen, json!({ "title": "Browser" })) } else { json!({ "title": "Browser", "baseVersion": seen["spec"]["version"] }) };
        server.patch(&path, json!({ "title": "API user" })).data();
        assert_eq!(read(&server, &spec)["spec"]["version"], 2, "예전 호출은 판을 올리지 않는다");

        let error = server.patch(&path, mine(&seen)).fails(409, "STALE_BRIEF");
        let now = read(&server, &spec);
        assert_eq!((titles(&now), &error["currentVersion"]), (vec!["API user", "Other"], &now["spec"]["version"]));
        assert_eq!(server.patch(&path, mine(&now)).data()["title"], "Browser", "다시 읽으면 저장된다");

        // 다른 블록의 편집은 이 블록을 막지 않는다.
        if with_nodes {
            let seen = read(&server, &spec);
            server.patch(&format!("/api/nodes/{other}"), json!({ "title": "Other edited" })).data();
            server.patch(&path, based_on(&seen, json!({ "title": "Again" }))).data();
        }
    }
}

#[test]
fn u02_a_revision_from_an_old_read_is_refused_whole() {
    let server = Server::new();
    let spec = spec(&server);
    let block = node(&server, &spec, "Retry");
    let path = format!("/api/specs/{spec}/revise");
    let revise = |title: &str| json!({ "note": "why", "author": "human", "title": title, "updateNodes": [{ "id": block, "title": "Reworded" }], "addNodes": [{ "kind": "Goal", "title": "Added", "body": "" }] });
    let seen = read(&server, &spec);
    server.patch(&format!("/api/specs/{spec}"), json!({ "title": "Theirs" })).data();
    assert_eq!(server.post(&path, based_on(&seen, revise("Mine"))).fails(409, "STALE_BRIEF")["currentVersion"], 2);
    let now = read(&server, &spec);
    assert_eq!((&now["spec"]["title"], titles(&now)), (&json!("Theirs"), vec!["Retry"]));

    // 고쳐 쓰려는 블록만 판 없이 바뀐 경우도 거절한다.
    server.patch(&format!("/api/nodes/{block}"), json!({ "title": "Their wording" })).data();
    server.post(&path, based_on(&now, revise("Mine"))).fails(409, "STALE_BRIEF");
    assert_eq!(titles(&read(&server, &spec)), ["Their wording"]);

    let version = read(&server, &spec)["spec"]["version"].as_i64().unwrap();
    assert_eq!(server.post(&path, based_on(&read(&server, &spec), revise("Mine"))).data()["spec"]["version"], version + 1);
    assert_eq!(titles(&read(&server, &spec)), ["Reworded", "Added"]);
    // 판을 모르는 예전 호출은 그대로 받는다.
    server.post(&path, json!({ "note": "old client", "title": "Old client" })).data();
}

/// 밝힌 블록은 그 요청이 고치지 않아도 모두 견준다. 명령줄의 `--base-nodes` 와 같다.
#[test]
fn every_block_named_by_a_spec_write_is_compared() {
    let server = Server::new();
    let spec = spec(&server);
    let (_, other) = (node(&server, &spec, "First"), node(&server, &spec, "Second"));
    let path = format!("/api/specs/{spec}");
    let seen = read(&server, &spec);
    let refused = |seen: &Value| {
        let before = read(&server, &spec);
        for reply in [
            server.post(&format!("{path}/revise"), based_on(seen, json!({ "note": "why", "title": "Mine" }))),
            server.post(&format!("{path}/nodes"), based_on(seen, json!({ "kind": "Goal", "title": "Mine", "body": "" }))),
            server.patch(&path, based_on(seen, json!({ "title": "Mine" }))),
        ] {
            assert_eq!(reply.fails(409, "STALE_BRIEF")["currentVersion"], before["spec"]["version"]);
        }
        assert_eq!(read(&server, &spec), before);
    };
    let mut stale = seen.clone();
    stale["nodes"][1]["updatedAt"] = json!("stale");
    refused(&stale);
    server.patch(&format!("/api/nodes/{other}"), json!({ "title": "Theirs" })).data();
    refused(&seen);
    delete(&server, &other, &json!({})).data();
    refused(&seen);
    server.post(&format!("{path}/revise"), based_on(&read(&server, &spec), json!({ "note": "why", "title": "Mine" }))).data();
}

#[test]
fn a_block_is_added_only_to_the_version_that_was_read() {
    let server = Server::new();
    let spec = spec(&server);
    let path = format!("/api/specs/{spec}/nodes");
    let new = |title: &str, base: Value| {
        let mut body = json!({ "kind": "Goal", "title": title, "body": "" });
        body.as_object_mut().unwrap().extend(base.as_object().unwrap().clone());
        body
    };
    server.post(&path, new("One", json!({ "baseVersion": 1 }))).data();
    assert_eq!(read(&server, &spec)["spec"]["version"], 2, "판을 밝힌 추가는 새 판이다");
    assert_eq!(server.post(&path, new("Two", json!({ "baseVersion": 1 }))).fails(409, "STALE_BRIEF")["currentVersion"], 2);
    server.post(&path, new("Two", json!({ "baseVersion": 0 }))).fails(400, "bad_request");
    server.post(&path, new("Two", json!({ "baseNodes": {} }))).fails(400, "bad_request");
    assert_eq!(titles(&read(&server, &spec)), ["One"]);

    // 답을 잃고 다시 보낸 요청은 판이 올랐어도 처음의 답을 받는다.
    let body = new("Two", json!({ "baseVersion": 2 }));
    let first = keyed(&server, &path, "add", &body).data();
    assert_eq!(keyed(&server, &path, "add", &body).data(), first);
    server.post(&path, new("Three", json!({}))).data();
    assert_eq!(titles(&read(&server, &spec)), ["One", "Two", "Three"]);
}

#[test]
fn u03_a_block_changed_after_it_was_read_is_not_deleted() {
    let server = Server::new();
    let spec = spec(&server);
    let (block, other) = (node(&server, &spec, "Retry"), node(&server, &spec, "Other"));
    let seen = read(&server, &spec);
    server.patch(&format!("/api/nodes/{block}"), json!({ "title": "Keep me" })).data();
    for base in [based_on(&seen, json!({})), json!({ "baseVersion": 1 })] {
        delete(&server, &block, &base).fails(409, "STALE_BRIEF");
        assert_eq!(titles(&read(&server, &spec)), ["Keep me", "Other"]);
    }
    let seen = read(&server, &spec);
    assert_eq!(delete(&server, &block, &based_on(&seen, json!({}))).data()["deleted"], json!(block));
    let now = read(&server, &spec);
    assert_eq!(now["spec"]["version"].as_i64().unwrap(), seen["spec"]["version"].as_i64().unwrap() + 1, "판을 밝힌 삭제는 새 판이다");
    delete(&server, &other, &json!({ "title": "x" })).fails(400, "bad_request");
    delete(&server, &other, &json!({})).data();
}

#[test]
fn u04_an_approval_covers_exactly_the_blocks_that_were_read() {
    type Change = fn(&Server, &str, &str);
    let changes: [(&str, Change); 3] = [
        ("added", |server, spec, _| drop(node(server, spec, "Unseen"))),
        ("edited", |server, _, block| drop(server.patch(&format!("/api/nodes/{block}"), json!({ "checked": true })).data())),
        ("deleted", |server, _, block| drop(delete(server, block, &json!({})).data())),
    ];
    for (what, change) in changes {
        for with_nodes in [true, false] {
            let server = Server::new();
            let spec = spec(&server);
            let block = node(&server, &spec, "Reviewed");
            let path = format!("/api/specs/{spec}");
            server.patch(&path, json!({ "status": "review" })).data();
            let approve = |seen: &Value| if with_nodes { based_on(seen, json!({ "status": "approved" })) } else { json!({ "status": "approved", "baseVersion": seen["spec"]["version"] }) };
            let seen = read(&server, &spec);
            change(&server, &spec, &block);
            server.patch(&path, approve(&seen)).fails(409, "STALE_BRIEF");
            assert_eq!(read(&server, &spec)["spec"]["status"], "review", "{what}");
            assert_eq!(server.patch(&path, approve(&read(&server, &spec))).data()["status"], "approved", "{what}");
        }
    }
}

#[test]
fn a_base_must_be_well_formed() {
    let server = Server::new();
    let spec = spec(&server);
    let path = format!("/api/nodes/{}", node(&server, &spec, "Retry"));
    for wrong in [json!({ "baseNodes": {} }), json!({ "baseVersion": 1, "baseNodes": [] }), json!({ "baseVersion": 1, "baseNodes": { "HUB-1": "x" } }), json!({ "baseVersion": 1, "baseNodes": { "NODE-1": 1 } })] {
        let mut body = json!({ "title": "x" });
        body.as_object_mut().unwrap().extend(wrong.as_object().unwrap().clone());
        server.patch(&path, body).fails(400, "bad_request");
    }
}

/// 만드는 요청마다 경로, 본문, 만들어진 것을 세는 SQL.
fn creations(spec: &str) -> Vec<(String, Value, &'static str)> {
    vec![
        ("/api/issues".into(), json!({ "title": "Pay", "goal": "g" }), "SELECT count(*) FROM issues"),
        ("/api/specs/propose".into(), json!({ "title": "Beta", "northStar": "two", "nodes": [], "forceNew": true }), "SELECT count(*) FROM specs"),
        (format!("/api/specs/{spec}/nodes"), json!({ "kind": "Goal", "title": "Once", "body": "" }), "SELECT count(*) FROM nodes"),
        (format!("/api/specs/{spec}/revise"), json!({ "note": "once", "addNodes": [{ "kind": "Goal", "title": "From a revision", "body": "" }], "baseVersion": 1 }), "SELECT count(*) FROM spec_revisions"),
        ("/api/artifacts".into(), json!({ "title": "a.txt", "mimeType": "text/plain", "contentBase64": "b25l" }), "SELECT count(*) FROM artifacts"),
    ]
}

#[test]
fn u09_u12_a_lost_answer_is_repeated_after_a_restart_and_by_another_server() {
    let mut server = Server::new();
    let spec = spec(&server);
    let db = server.dir.path().join(".dotskills/hub.sqlite");
    let serve = || start(ServerConfig::new(db.clone())).unwrap_or_else(|error| panic!("{}", error.message()));
    for (path, body, sql) in creations(&spec) {
        let rows = |server: &Server| server.db().query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        let before = rows(&server);
        let first = keyed(&server, &path, &path, &body).data();
        assert_eq!(rows(&server), before + 1, "{path}");
        assert_eq!(keyed(&server, &path, &path, &body).data(), first, "{path}: 같은 서버");

        // 같은 파일을 연 두 번째 서버.
        let other = serve();
        let second = Server { port: other.addr().port(), token: other.token().to_owned(), handle: Some(other), dir: tempfile::tempdir().unwrap() };
        assert_eq!(keyed(&second, &path, &path, &body).data(), first, "{path}: 다른 서버");
        keyed(&second, &path, &path, &json!({ "title": "Other", "goal": "g", "note": "n" })).fails(400, "bad_request");
        drop(second);

        // 다시 켠 서버.
        drop(server.handle.take());
        let again = serve();
        (server.port, server.token) = (again.addr().port(), again.token().to_owned());
        server.handle = Some(again);
        assert_eq!(keyed(&server, &path, &path, &body).data(), first, "{path}: 다시 켠 서버");
        assert_eq!(rows(&server), before + 1, "{path}");
    }
}

#[test]
fn u09_two_servers_racing_on_one_key_create_one_row() {
    let server = Server::new();
    let other = start(ServerConfig::new(server.dir.path().join(".dotskills/hub.sqlite"))).unwrap_or_else(|error| panic!("{}", error.message()));
    let second = Server { port: other.addr().port(), token: other.token().to_owned(), handle: Some(other), dir: tempfile::tempdir().unwrap() };
    let body = json!({ "title": "Pay", "goal": "g" });
    for round in 1..=5 {
        let gate = Barrier::new(4);
        let answers: Vec<Value> = thread::scope(|scope| {
            let sent: Vec<_> = [&server, &second, &server, &second]
                .into_iter()
                .map(|to| {
                    let (gate, body) = (&gate, &body);
                    scope.spawn(move || {
                        gate.wait();
                        keyed(to, "/api/issues", &format!("race {round}"), body).data()
                    })
                })
                .collect();
            sent.into_iter().map(|reply| reply.join().unwrap()).collect()
        });
        assert!(answers.iter().all(|answer| *answer == answers[0]), "{answers:#?}");
        assert_eq!(server.get("/api/issues").data().as_array().unwrap().len(), round);
    }
}

/// 이 표가 없던 판이 만든 데이터베이스도 그대로 열고, `schema_version` 을 올리지 않으므로 그 판도 계속 열 수 있다.
#[test]
fn u09_an_older_database_gains_the_table_without_a_new_schema_version() {
    let mut server = Server::new();
    server.db().execute_batch("DROP TABLE idempotency").unwrap();
    // 표는 파일을 열 때 만든다. 도는 서버는 요청마다 확인하지 않는다.
    drop(server.handle.take());
    let again = start(ServerConfig::new(server.dir.path().join(".dotskills/hub.sqlite"))).unwrap_or_else(|error| panic!("{}", error.message()));
    (server.port, server.token) = (again.addr().port(), again.token().to_owned());
    server.handle = Some(again);
    let version = || server.db().query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |row| row.get::<_, String>(0)).unwrap();
    assert_eq!(version(), "2");
    let body = json!({ "title": "Pay", "goal": "g" });
    let first = keyed(&server, "/api/issues", "k", &body).data();
    assert_eq!(keyed(&server, "/api/issues", "k", &body).data(), first);
    assert_eq!(version(), "2");
}
