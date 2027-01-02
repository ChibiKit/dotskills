//! 화면과 맺은 선택 약속: 읽은 판(`baseVersion`·`briefHash`), 어긋난 검수 판정, 크기 상한, 같은 요청의 재전송(`Idempotency-Key`).
//! 어느 것도 보내지 않는 예전 호출은 그대로 동작해야 한다.
use super::hub_server::{id, Reply, Server};
use dotskills::hub::server::ARTIFACT_BODY_LIMIT;
use serde_json::{json, Value};
use std::{sync::Barrier, thread};

fn spec(server: &Server) -> String {
    id(&server.post("/api/specs", json!({ "title": "Checkout", "northStar": "Nobody pays twice" })).data())
}

fn node(server: &Server, spec: &str) -> String {
    id(&server.post(&format!("/api/specs/{spec}/nodes"), json!({ "kind": "Requirement", "title": "Retry", "body": "Retry a failed payment" })).data())
}

fn keyed(server: &Server, path: &str, key: &str, body: &Value) -> Reply {
    server.send("POST", path, &format!("X-Dotskills-Token: {}\r\nIdempotency-Key: {key}\r\n", server.token), &body.to_string())
}

fn count(server: &Server, path: &str) -> usize {
    server.get(path).data().as_array().unwrap().len()
}

#[test]
fn d01_a_spec_edit_from_an_old_version_is_refused() {
    let server = Server::new();
    let path = format!("/api/specs/{}", spec(&server));
    let first = server.patch(&path, json!({ "title": "First", "baseVersion": 1 })).data();
    assert_eq!(first["version"], 2);

    let error = server.patch(&path, json!({ "title": "Second", "baseVersion": 1 })).fails(409, "STALE_BRIEF");
    assert_eq!((&error["currentVersion"], error.get("brief_hash")), (&json!(2), None), "{error}");
    let kept = server.get(&path).data();
    assert_eq!((&kept["spec"]["title"], &kept["spec"]["version"]), (&json!("First"), &json!(2)));

    // 거절당한 쪽은 알려 준 판으로 다시 보낼 수 있고, 판을 모르는 호출은 예전처럼 저장된다.
    assert_eq!(server.patch(&path, json!({ "title": "Second", "baseVersion": error["currentVersion"] })).data()["version"], 3);
    assert_eq!(server.patch(&path, json!({ "title": "Third" })).data()["version"], 4);
    assert_eq!(server.patch(&path, json!({ "title": "Fourth", "baseVersion": null })).data()["version"], 5);
    for wrong in [json!("5"), json!(0), json!(1.5), json!(true)] {
        server.patch(&path, json!({ "title": "x", "baseVersion": wrong })).fails(400, "bad_request");
    }
}

#[test]
fn d01_only_one_of_two_simultaneous_edits_wins() {
    let server = Server::new();
    let path = format!("/api/specs/{}", spec(&server));
    let gate = Barrier::new(8);
    let statuses: Vec<u16> = thread::scope(|scope| {
        let edits: Vec<_> = (0..8)
            .map(|n| {
                let (server, path, gate) = (&server, &path, &gate);
                scope.spawn(move || {
                    gate.wait();
                    server.patch(path, json!({ "title": format!("Edit {n}"), "baseVersion": 1 })).status
                })
            })
            .collect();
        edits.into_iter().map(|edit| edit.join().unwrap()).collect()
    });
    assert_eq!(statuses.iter().filter(|status| **status == 200).count(), 1, "{statuses:?}");
    assert_eq!(statuses.iter().filter(|status| **status == 409).count(), 7, "{statuses:?}");
    assert_eq!(server.get(&path).data()["spec"]["version"], 2);
}

/// 승인 전의 명세에서도 `baseVersion` 을 보낸 노드 편집은 판을 올린다. 그래야 같은 판을 본 다음 편집이 걸린다.
#[test]
fn d01_only_one_of_two_simultaneous_node_edits_wins_in_a_draft() {
    let server = Server::new();
    let edits = [json!({ "title": "A" }), json!({ "title": "B" })];
    let checks = [json!({ "checked": true }), json!({ "checked": true, "body": "B" })];
    for (round, pair) in [&edits, &edits, &edits, &edits, &edits, &checks, &checks].into_iter().enumerate() {
        let spec = spec(&server);
        if round % 2 == 1 {
            server.db().execute("UPDATE specs SET status='review' WHERE id=?1", [&spec]).unwrap();
        }
        let path = format!("/api/nodes/{}", node(&server, &spec));
        let gate = Barrier::new(2);
        let replies: Vec<Reply> = thread::scope(|scope| {
            let sent: Vec<_> = pair
                .iter()
                .map(|edit| {
                    let (server, path, gate, mut body) = (&server, &path, &gate, edit.clone());
                    body["baseVersion"] = json!(1);
                    scope.spawn(move || {
                        gate.wait();
                        server.patch(path, body)
                    })
                })
                .collect();
            sent.into_iter().map(|edit| edit.join().unwrap()).collect()
        });
        let statuses: Vec<u16> = replies.iter().map(|reply| reply.status).collect();
        assert!(matches!(statuses[..], [200, 409] | [409, 200]), "round {round}: {statuses:?}");
        let (won, lost) = if statuses[0] == 200 { (0, 1) } else { (1, 0) };
        assert_eq!(replies[lost].fails(409, "STALE_BRIEF")["currentVersion"], 2);
        let after = server.get(&format!("/api/specs/{spec}")).data();
        assert_eq!((&after["spec"]["version"], after["revisions"].as_array().unwrap().len()), (&json!(2), 2), "판마다 개정이 하나씩 남는다");
        assert_eq!(after["nodes"][0], replies[won].data(), "거절된 편집은 남지 않는다");
    }
}

#[test]
fn d01_a_draft_node_edit_without_a_base_keeps_the_version() {
    let server = Server::new();
    let spec = spec(&server);
    let path = format!("/api/nodes/{}", node(&server, &spec));
    server.patch(&path, json!({ "title": "A" })).data();
    server.patch(&path, json!({ "checked": true, "baseVersion": null })).data();
    assert_eq!(server.get(&format!("/api/specs/{spec}")).data()["spec"]["version"], 1);
    // 거절된 편집도 판을 올리지 않는다.
    server.patch(&path, json!({ "title": " ", "baseVersion": 1 })).fails(400, "invalid_input");
    assert_eq!(server.get(&format!("/api/specs/{spec}")).data()["spec"]["version"], 1);
}

#[test]
fn d01_a_node_edit_is_checked_against_the_version_of_its_spec() {
    let server = Server::new();
    let spec = spec(&server);
    let path = format!("/api/nodes/{}", node(&server, &spec));
    assert_eq!(server.patch(&path, json!({ "title": "Retry once", "baseVersion": 1 })).data()["title"], "Retry once");
    server.patch(&format!("/api/specs/{spec}"), json!({ "title": "Moved on" })).data();

    let error = server.patch(&path, json!({ "title": "Late", "baseVersion": 1 })).fails(409, "STALE_BRIEF");
    assert_eq!(error["currentVersion"], 3);
    assert_eq!(server.get(&format!("/api/specs/{spec}")).data()["nodes"][0]["title"], "Retry once");
    server.patch(&path, json!({ "title": "Late", "baseVersion": 3 })).data();
    server.patch(&path, json!({ "checked": true })).data();

    // 이슈에 달린 규칙에는 견줄 판이 없다. 검사하지 않고 통과시키면 지켜진 줄 안다.
    let issue = server.issue("Pay");
    let rule = id(&server.post(&format!("/api/issues/{issue}/constraints"), json!({ "title": "t", "body": "b" })).data());
    server.patch(&format!("/api/nodes/{rule}"), json!({ "title": "x", "baseVersion": 1 })).fails(400, "invalid_input");
    server.patch("/api/nodes/NODE-999", json!({ "title": "x", "baseVersion": 1 })).fails(404, "not_found");
}

#[test]
fn d02_the_issue_tells_the_brief_hash_that_patch_accepts() {
    let server = Server::new();
    let path = format!("/api/issues/{}", server.issue("Boundaries"));
    let read = || server.get(&path).data()["briefHash"].as_str().map(str::to_owned);
    let hash = read().expect("briefHash");
    assert_eq!(server.get(&format!("{path}/brief")).data()["briefHash"], json!(hash));

    server.patch(&path, json!({ "owns": ["src/a.rs"] })).data();
    let current = read().unwrap();
    assert_ne!(current, hash);
    let error = server.patch(&path, json!({ "fails": ["x"], "briefHash": hash })).fails(409, "STALE_BRIEF");
    assert_eq!(error["brief_hash"], json!(current));
    let kept = server.get(&path).data()["issue"].clone();
    assert_eq!((&kept["owns"], &kept["fails"]), (&json!(["src/a.rs"]), &json!([])));
    assert_eq!(server.patch(&path, json!({ "fails": ["x"], "briefHash": current })).data()["owns"], json!(["src/a.rs"]));
}

#[test]
fn d04_a_failed_stage_cannot_carry_a_pass() {
    let server = Server::new();
    let issue = server.issue("Review");
    let path = format!("/api/issues/{issue}/stamps");
    let stamp = |stage: &str, verdict: &str| {
        server.post(&path, json!({ "stage": stage, "commitSha": "abc1234", "testCmd": "cargo test", "testSummary": "ok", "reviewerModel": "r", "authorModel": "a", "verdict": verdict }))
    };
    for stage in ["R1Fail", "R2Fail"] {
        stamp(stage, "pass").fails(400, "invalid_input");
    }
    assert_eq!(server.get(&format!("/api/issues/{issue}")).data()["stamps"], json!([]));
    // 통과 단계의 fail 은 화면도 받는 기록이다. 증거로는 세지 않는다.
    for (stage, verdict) in [("R1Fail", "fail"), ("R2Fail", "fail"), ("R1Pass", "pass"), ("R1Pass", "fail"), ("R2Pass", "pass"), ("R2Pass", "fail"), ("DoneProof", "pass"), ("DoneProof", "fail")] {
        assert_eq!(stamp(stage, verdict).data()["verdict"], verdict, "{stage}");
    }
}

#[test]
fn b03_health_reports_the_limit_the_server_enforces() {
    let server = Server::new();
    let health = server.get("/api/health").data();
    assert_eq!(health["artifactLimit"], json!(ARTIFACT_BODY_LIMIT));
    let declare = |length: usize| {
        let head = format!("POST /api/artifacts HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Dotskills-Token: {}\r\nContent-Length: {length}\r\n\r\n", server.port, server.token);
        server.raw(head.as_bytes())
    };
    declare(health["artifactLimit"].as_u64().unwrap() as usize + 1).fails(413, "payload_too_large");
}

#[test]
fn d06_d18_a_repeated_key_creates_one_row_and_repeats_the_answer() {
    let server = Server::new();
    let cases = [
        ("/api/issues", "/api/issues", json!({ "title": "Pay", "goal": "ship it" })),
        ("/api/specs", "/api/specs", json!({ "title": "Alpha", "northStar": "one" })),
        ("/api/specs/propose", "/api/specs", json!({ "title": "Beta", "northStar": "two", "nodes": [], "forceNew": true })),
    ];
    for (path, list, body) in cases {
        let before = count(&server, list);
        let first = keyed(&server, path, path, &body).data();
        assert_eq!(keyed(&server, path, path, &body).data(), first, "{path}");
        assert_eq!(count(&server, list), before + 1, "{path}");
        // 다른 키와 키 없는 호출은 저마다 새로 만든다.
        keyed(&server, path, &format!("{path} again"), &body).data();
        server.post(path, body).data();
        assert_eq!(count(&server, list), before + 3, "{path}");
    }
}

#[test]
fn d18_a_double_click_creates_one_spec() {
    let server = Server::new();
    let body = json!({ "title": "Beta", "northStar": "two", "nodes": [], "forceNew": true });
    let gate = Barrier::new(6);
    let answers: Vec<Value> = thread::scope(|scope| {
        let clicks: Vec<_> = (0..6)
            .map(|_| {
                scope.spawn(|| {
                    gate.wait();
                    keyed(&server, "/api/specs/propose", "click", &body).data()
                })
            })
            .collect();
        clicks.into_iter().map(|click| click.join().unwrap()).collect()
    });
    assert!(answers.iter().all(|answer| *answer == answers[0]), "{answers:#?}");
    assert_eq!(count(&server, "/api/specs"), 1);
}

#[test]
fn d06_a_key_stands_for_one_request_and_a_refusal_is_not_remembered() {
    let server = Server::new();
    let body = json!({ "title": "Pay", "goal": "ship it" });
    keyed(&server, "/api/issues", "k", &body).data();
    keyed(&server, "/api/issues", "k", &json!({ "title": "Other", "goal": "ship it" })).fails(400, "bad_request");
    assert_eq!(count(&server, "/api/issues"), 1);

    let child = json!({ "title": "Child", "goal": "g", "parentId": "HUB-2" });
    assert_ne!(keyed(&server, "/api/issues", "retry", &child).status, 200);
    server.issue("Parent");
    keyed(&server, "/api/issues", "retry", &child).data();

    for wrong in ["", &"k".repeat(256)] {
        keyed(&server, "/api/issues", wrong, &body).fails(400, "bad_request");
    }
    let twice = format!("X-Dotskills-Token: {}\r\nIdempotency-Key: a\r\nIdempotency-Key: b\r\n", server.token);
    server.send("POST", "/api/issues", &twice, &body.to_string()).fails(400, "bad_request");
}
