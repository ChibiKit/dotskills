//! Linear 이관: 다시 불러온 결과가 새로 옮긴 결과와 같고, 검증은 다른 칸을 빠짐없이 짚는다.
use super::hub_cli::{differences, Hub};
use dotskills::hub::store::{HubStore, IssuePatch};
use serde_json::{json, Value};

fn one(issue: Value) -> Value {
    let mut full = json!({ "identifier": "T-1", "title": "Work" });
    full.as_object_mut().unwrap().extend(issue.as_object().unwrap().clone());
    json!([full])
}

fn count(h: &Hub, table: &str) -> i64 {
    h.db().query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

/// 외부 참조로 찾은 이슈의 한 칸.
fn stored(h: &Hub, identifier: &str, column: &str) -> Option<String> {
    let sql = format!("SELECT {column} FROM issues WHERE external_ref=?1");
    h.db().query_row(&sql, [format!("linear:{identifier}")], |r| r.get(0)).unwrap()
}

#[test]
fn e01_verify_refuses_a_different_assignee_and_saves_nothing() {
    let h = Hub::init();
    let export = one(json!({ "assignee": "Jia" }));
    h.import(&export, true).unwrap();
    h.db().execute("UPDATE issues SET assignee='Noah'", []).unwrap();

    let mut more = export.clone();
    more.as_array_mut().unwrap().push(json!({ "identifier": "T-2", "title": "New" }));
    let found = differences(h.import(&more, true));
    assert!(found.contains("issue T-1 assignee") && found.contains("Jia") && found.contains("Noah"), "{found}");
    assert_eq!(count(&h, "issues"), 1, "새 이슈도 함께 되돌린다");

    // 검증을 부르지 않으면 허브에서 고친 담당자를 남긴다.
    h.import(&export, false).unwrap();
    assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Noah");
}

#[test]
fn e01_a_missing_assignee_is_not_a_cleared_one() {
    let h = Hub::init();
    h.import(&one(json!({ "assignee": { "name": "Jia" } })), true).unwrap();
    // 생략: 모르는 값이므로 그대로 두고 견주지도 않는다.
    h.import(&one(json!({ "priority": 1 })), true).unwrap();
    assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Jia");
    // null: 담당자를 비웠다.
    let cleared = one(json!({ "assignee": null }));
    h.import(&cleared, true).unwrap();
    assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "");
    h.db().execute("UPDATE issues SET assignee='Noah'", []).unwrap();
    assert!(differences(h.import(&cleared, true)).contains("issue T-1 assignee"));
}

#[test]
fn e01_an_unreadable_assignee_is_refused_instead_of_cleared() {
    let h = Hub::init();
    h.import(&one(json!({ "assignee": "Jia" })), true).unwrap();
    let rows = || (count(&h, "issues"), count(&h, "events"));
    let before = rows();
    for wrong in [
        json!({ "id": "user-1" }), json!({}), json!({ "name": null }), json!({ "name": 7 }), json!({ "displayName": " ", "name": "" }),
        json!(""), json!(" "), json!(7), json!(true), json!(["Jia"]),
    ] {
        for verify in [true, false] {
            // 앞뒤의 멀쩡한 이슈도 함께 되돌린다.
            let export = json!([
                { "identifier": "T-0", "title": "Before" }, { "identifier": "T-1", "title": "Changed", "assignee": wrong },
                { "identifier": "T-2", "title": "After" },
            ]);
            let error = h.import(&export, verify).unwrap_err();
            assert_eq!(error["code"], "invalid_input", "{wrong}");
            let message = error["message"].as_str().unwrap();
            assert!(message.contains("T-1") && message.contains("assignee"), "{message}");
            assert_eq!(rows(), before, "{wrong}");
            assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Jia");
            assert_eq!(stored(&h, "T-1", "title").unwrap(), "Work");
        }
    }
    for (given, want) in [
        (json!({ "id": "user-1", "name": "Noah" }), "Noah"), (json!({ "displayName": "Mina", "name": "mina.k" }), "Mina"),
        (json!({ "displayName": "", "name": "Sol" }), "Sol"), (json!("Jia"), "Jia"),
    ] {
        h.import(&one(json!({ "assignee": given })), true).unwrap();
        assert_eq!(stored(&h, "T-1", "assignee").unwrap(), want);
    }
}

/// `before` 로 옮긴 담당자를 허브에서 Noah 로 고친 뒤, 담당자와 라벨이 적힌 새 내보내기를 이슈 하나와 함께 부른다.
fn reimport_after_edit(before: Value, after: Value, verify: bool) -> (Hub, Result<Value, Value>) {
    let h = Hub::init();
    h.import(&one(before), true).unwrap();
    let edit = IssuePatch { assignee: Some("Noah".into()), ..IssuePatch::default() };
    let _ = HubStore::open(h.0.path().join(".dotskills/hub.sqlite")).unwrap().update_issue("HUB-1".parse().unwrap(), &edit, "qa").unwrap();
    let mut export = one(after);
    export[0]["labels"] = json!([]);
    export.as_array_mut().unwrap().push(json!({ "identifier": "T-2", "title": "New" }));
    let done = h.import(&export, verify);
    (h, done)
}

#[test]
fn e01_an_unrelated_change_keeps_a_local_assignee() {
    let jia = || json!({ "assignee": "Jia" });
    for (before, after, want) in [
        (jia(), jia(), "Jia"),
        (json!({ "assignee": null }), json!({ "assignee": null }), ""),
        // 같은 사람을 적은 모양만 달라졌다.
        (jia(), json!({ "assignee": { "id": "user-1", "name": "Jia" } }), "Jia"),
    ] {
        let (h, done) = reimport_after_edit(before.clone(), after.clone(), false);
        let report = done.unwrap();
        assert_eq!((&report["issuesImported"], &report["issuesUpdated"]), (&json!(1), &json!(1)));
        assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Noah", "{after}");
        assert_eq!(count(&h, "issues"), 2);

        let (h, done) = reimport_after_edit(before, after.clone(), true);
        let only = json!([format!("issue T-1 assignee: expected {want:?}, found \"Noah\"")]);
        assert_eq!(differences(done), only.to_string());
        assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Noah", "{after}");
        assert_eq!(count(&h, "issues"), 1, "새 이슈도 함께 되돌린다");
    }
}

#[test]
fn e01_a_changed_assignee_replaces_a_local_one() {
    for (before, after, want) in [
        (json!({ "assignee": "Jia" }), json!({ "assignee": "Kai" }), "Kai"),
        (json!({ "assignee": "Jia" }), json!({ "assignee": null }), ""),
        (json!({ "assignee": null }), json!({ "assignee": "Kai" }), "Kai"),
        (json!({}), json!({ "assignee": "Kai" }), "Kai"),
        (json!({}), json!({ "assignee": null }), ""),
        // 생략은 모른다는 뜻이라 바꾸지도 견주지도 않는다.
        (json!({ "assignee": "Jia" }), json!({}), "Noah"),
    ] {
        for verify in [false, true] {
            let (h, done) = reimport_after_edit(before.clone(), after.clone(), verify);
            done.unwrap();
            assert_eq!(stored(&h, "T-1", "assignee").unwrap(), want, "{before} -> {after}");
            assert_eq!(count(&h, "issues"), 2);
        }
    }
    // 옛 판이 읽지 못한 채 비워 둔 담당자는 견줄 이름이 없으므로 새 이름을 따른다.
    let h = Hub::init();
    h.import(&one(json!({ "assignee": null })), true).unwrap();
    let old = "UPDATE events SET payload_json=json_set(payload_json,'$.assignee',json('{\"id\":\"user-1\"}')) WHERE kind='linear.issue'";
    assert_eq!(h.db().execute(old, []).unwrap(), 1);
    h.import(&one(json!({ "assignee": "Kai" })), true).unwrap();
    assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Kai");
}

#[test]
fn e02_numeric_ids_name_the_same_things_as_text_ids() {
    let twins = |a: Value, b: Value| {
        json!([{ "identifier": "I-1", "title": "Work", "projectId": a, "projectName": "Twin" },
               { "identifier": "I-2", "title": "Work", "projectId": b, "projectName": "Twin" }])
    };
    for (a, b) in [(json!(7), json!(8)), (json!("7"), json!("8")), (json!(7), json!("8"))] {
        let h = Hub::init();
        assert_eq!(h.import(&twins(a, b), true).unwrap()["projectsImported"], 2);
        assert_ne!(stored(&h, "I-1", "spec_id"), stored(&h, "I-2", "spec_id"));
        // 숫자와 글자는 같은 ID 이므로 표기가 섞여도 늘지 않는다.
        let again = h.import(&twins(json!("7"), json!(8)), true).unwrap();
        assert_eq!((&again["projectsImported"], &again["projectsUpdated"]), (&json!(0), &json!(0)));
    }

    let h = Hub::init();
    h.import(&json!({ "projects": [{ "id": "7", "name": "Board" }], "issues": [{ "identifier": "I-1", "title": "A", "projectId": 7 }] }), true).unwrap();
    assert_eq!(stored(&h, "I-1", "spec_id").as_deref(), Some("SPEC-1"));
}

#[test]
fn e02_numeric_parents_are_linked_or_refused() {
    for (own, parent) in [(json!("7"), json!(7)), (json!(7), json!("7")), (json!(7), json!(7))] {
        let h = Hub::init();
        let export = json!([{ "identifier": "C-1", "title": "Child", "parentIdentifier": parent }, { "identifier": own, "title": "Parent" }]);
        h.import(&export, true).unwrap();
        assert_eq!(stored(&h, "C-1", "parent_id").as_deref(), Some("HUB-2"), "{own} {parent}");
    }
    // 읽을 수 없는 값은 없는 것으로 넘기지 않고 어디인지 알린다.
    for (field, value) in [
        ("parentIdentifier", json!(7)), ("parentIdentifier", json!({ "id": 7 })), ("projectId", json!([7])), ("projectId", json!(1.5)), ("projectId", json!(true)),
    ] {
        let h = Hub::init();
        let error = h.import(&one(json!({ field: value })), true).unwrap_err();
        assert_eq!(error["code"], "invalid_input", "{field} {value}");
        assert!(error["message"].as_str().unwrap().contains("T-1"), "{error}");
        assert_eq!(count(&h, "issues"), 0);
    }
}

#[test]
fn e03_a_corrected_creation_time_is_saved_and_a_bad_one_refused() {
    let h = Hub::init();
    let export = |created: Value| one(json!({ "createdAt": created, "updatedAt": "2024-02-01T00:00:00.000Z" }));
    h.import(&export(json!("2024-01-01T00:00:00.000Z")), true).unwrap();
    let corrected = export(json!("2024-01-12T09:00:00+09:00"));
    assert_eq!(h.import(&corrected, true).unwrap()["issuesUpdated"], 1);
    assert_eq!(stored(&h, "T-1", "created_at").unwrap(), "2024-01-12T00:00:00.000Z");
    assert_eq!(stored(&h, "T-1", "updated_at").unwrap(), "2024-02-01T00:00:00.000Z");

    for bad in [json!("yesterday"), json!(""), json!(7)] {
        for verify in [true, false] {
            let error = h.import(&export(bad.clone()), verify).unwrap_err();
            assert_eq!(error["code"], "invalid_input", "{bad}");
            assert!(error["message"].as_str().unwrap().contains("T-1 createdAt"), "{error}");
        }
    }
    assert_eq!(stored(&h, "T-1", "created_at").unwrap(), "2024-01-12T00:00:00.000Z");

    // 옛 판이 원본만 새로 적고 열은 남겨 둔 파일도 바로잡는다. 허브에서 고친 칸은 건드리지 않는다.
    h.db().execute("UPDATE issues SET created_at='2024-01-01T00:00:00.000Z',title='Local'", []).unwrap();
    assert_eq!(h.import(&corrected, false).unwrap()["issuesUpdated"], 1);
    assert_eq!(stored(&h, "T-1", "created_at").unwrap(), "2024-01-12T00:00:00.000Z");
    assert_eq!(stored(&h, "T-1", "title").unwrap(), "Local");
    // 시각을 생략하면 전에 옮긴 값을 남긴다.
    h.import(&one(json!({})), true).unwrap();
    assert_eq!(stored(&h, "T-1", "created_at").unwrap(), "2024-01-12T00:00:00.000Z");
}

#[test]
fn e04_a_cleared_project_description_matches_a_fresh_import() {
    let board = |name: &str, more: Value| {
        let mut project = json!({ "id": "p", "name": name });
        project.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        json!({ "projects": [project], "issues": [] })
    };
    let text = |h: &Hub| {
        let spec = h.ok("spec show SPEC-1")["spec"].clone();
        (spec["title"].clone(), spec["northStar"].clone())
    };
    let fresh = |export: &Value| {
        let h = Hub::init();
        h.import(export, true).unwrap();
        text(&h)
    };
    let steps = [
        (board("Board", json!({ "description": "First" })), board("Board", json!({ "description": null }))),
        (board("Board", json!({ "description": "First" })), board("Next", json!({ "description": null }))),
        // 이름에서 온 의도는 이름을 따라간다.
        (board("Board", json!({})), board("Next", json!({}))),
    ];
    for (before, after) in &steps {
        let h = Hub::init();
        h.import(before, true).unwrap();
        assert_eq!(h.import(after, true).unwrap()["projectsUpdated"], 1);
        assert_eq!(text(&h), fresh(after), "{after}");
    }
    // 필드가 없으면 지운 것이 아니므로 적어 둔 설명을 남긴다.
    let h = Hub::init();
    h.import(&steps[0].0, true).unwrap();
    h.import(&board("Next", json!({})), true).unwrap();
    assert_eq!(text(&h), (json!("Next"), json!("First")));
    // 비운 설명도 검증한다.
    let h = Hub::init();
    h.import(&steps[0].1, true).unwrap();
    h.db().execute("UPDATE specs SET north_star='Other'", []).unwrap();
    assert!(differences(h.import(&steps[0].1, true)).contains("project p northStar"));
}

#[test]
fn e05_an_edited_comment_is_kept_as_a_revision() {
    let export = |body: &str| one(json!({ "comments": [{ "id": "c1", "body": body }, { "id": "c2", "body": "same" }] }));
    let bodies = |h: &Hub| -> Vec<String> {
        let sql = "SELECT json_extract(payload_json,'$.body') FROM events
            WHERE kind='linear.comment' AND json_extract(payload_json,'$.id')='c1' ORDER BY seq";
        let db = h.db();
        let mut query = db.prepare(sql).unwrap();
        let found = query.query_map([], |r| r.get(0)).unwrap();
        found.map(Result::unwrap).collect()
    };
    for verify in [false, true] {
        let h = Hub::init();
        h.import(&export("old"), true).unwrap();
        for (body, written, history) in [("new", 1, vec!["old", "new"]), ("new", 0, vec!["old", "new"]), ("old", 1, vec!["old", "new", "old"])] {
            let report = h.import(&export(body), verify).unwrap();
            assert_eq!((&report["commentsImported"], &report["commentsSkipped"]), (&json!(written), &json!(2 - written)), "{body}");
            assert_eq!(bodies(&h), history);
        }
        assert_eq!(h.import(&export("old"), true).unwrap()["verifyOk"], true);
    }
}

#[test]
fn e05_repeated_ids_in_one_export_do_not_pile_up() {
    let h = Hub::init();
    let export = one(json!({ "comments": [{ "id": 7, "body": "a" }, { "id": "7", "body": "b" }] }));
    for _ in 0..3 {
        h.import(&export, false).unwrap();
    }
    let sql = "SELECT count(*) FROM events WHERE kind='linear.comment'";
    assert_eq!(h.db().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    assert!(differences(h.import(&export, true)).contains("duplicate comment on T-1"));
}

#[test]
fn e07_one_project_id_with_two_names_is_refused_in_any_order() {
    let issue = |key: &str, name: &str| json!({ "identifier": key, "title": "Work", "projectId": "p", "projectName": name });
    let (first, second) = (issue("I-1", "First"), issue("I-2", "Second"));
    let refused = |issues: Value| {
        let h = Hub::init();
        let error = h.import(&issues, true).unwrap_err();
        assert_eq!((&error["code"], count(&h, "specs"), count(&h, "issues")), (&json!("invalid_input"), 0, 0));
        error["message"].as_str().unwrap().to_owned()
    };
    let message = refused(json!([first, second]));
    for word in ["p", "First", "Second"] {
        assert!(message.contains(word), "{message}");
    }
    assert_eq!(refused(json!([second, first])), message);

    // 프로젝트 목록이 있으면 그것이 기준이다.
    let h = Hub::init();
    for issues in [json!([first, second]), json!([second, first])] {
        h.import(&json!({ "projects": [{ "id": "p", "name": "Source of truth" }], "issues": issues }), true).unwrap();
        let spec = h.ok("spec show SPEC-1")["spec"].clone();
        assert_eq!((&spec["title"], &spec["version"]), (&json!("Source of truth"), &json!(1)));
    }
    // 이름이 같거나 한쪽에만 있으면 하나로 묶는다.
    let h = Hub::init();
    let bare = json!({ "identifier": "I-3", "title": "Work", "projectId": "p" });
    assert_eq!(h.import(&json!([bare, first, issue("I-2", "First")]), true).unwrap()["projectsImported"], 1);
}

/// 같은 값을 달리 적었거나 `updatedAt` 만 바뀐 내보내기는 바뀌지 않은 내보내기와 똑같이 다룬다.
#[test]
fn l01_another_spelling_of_the_same_export_keeps_local_edits() {
    let base = json!({
        "identifier": 7, "title": "Work", "description": "Original", "state": "Todo", "projectId": 7, "projectName": "P",
        "createdAt": "2026-03-01T09:00:00Z", "updatedAt": "2026-03-02T09:00:00Z", "comments": [{ "id": 1, "body": "c", "createdAt": "2026-03-01T10:00:00Z" }],
    });
    let with = |key: &str, value: Value| {
        let mut next = base.clone();
        next[key] = value;
        next
    };
    for after in [
        base.clone(), with("identifier", json!("7")), with("projectId", json!("7")), with("parentIdentifier", json!(null)),
        with("createdAt", json!("2026-03-01T09:00:00.000Z")), with("createdAt", json!("2026-03-01T18:00:00+09:00")), with("updatedAt", json!("2026-05-05T09:00:00Z")),
        with("comments", json!([{ "id": "1", "body": "c", "createdAt": "2026-03-01T10:00:00.000Z" }])),
    ] {
        for verify in [true, false] {
            let h = Hub::init();
            h.import(&json!([base]), true).unwrap();
            h.db().execute("UPDATE issues SET title='Edited here', goal='Reviewed', status='InProgress'", []).unwrap();
            let done = h.import(&json!([after]), verify);
            if verify {
                let found = differences(done);
                assert!(["title", "goal", "status"].iter().all(|field| found.contains(&format!("issue 7 {field}"))), "{after}: {found}");
            } else {
                let report = done.unwrap();
                let counts = ["issuesImported", "issuesUpdated", "projectsImported", "projectsUpdated", "commentsImported"].map(|key| report[key].clone());
                assert_eq!(counts, [0, 0, 0, 0, 0].map(|n| json!(n)), "{after}");
            }
            let kept = h.ok("issue show HUB-1");
            assert_eq!([&kept["title"], &kept["goal"], &kept["status"]], [&json!("Edited here"), &json!("Reviewed"), &json!("InProgress")], "{after}");
        }
    }
    // 내용이 정말 바뀌면 전처럼 맞춘다.
    let h = Hub::init();
    h.import(&json!([base]), true).unwrap();
    assert_eq!(h.import(&json!([with("title", json!("New"))]), true).unwrap()["issuesUpdated"], 1);
    assert_eq!(h.ok("issue show HUB-1")["title"], "New");
}

/// 담당자를 생략한 내보내기가 사이에 끼어도, 마지막으로 적힌 담당자와 견준다.
#[test]
fn l02_an_export_without_assignees_does_not_reset_the_comparison() {
    let (kim, omitted) = (json!({ "assignee": "Kim" }), json!({}));
    for (last, want) in [(kim.clone(), "Lee"), (json!({ "assignee": "Park" }), "Park"), (json!({ "assignee": null }), "")] {
        let h = Hub::init();
        h.import(&one(kim.clone()), true).unwrap();
        h.db().execute("UPDATE issues SET assignee='Lee'", []).unwrap();
        for _ in 0..2 {
            h.import(&one(omitted.clone()), true).unwrap();
            assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Lee");
        }
        h.import(&one(last.clone()), false).unwrap();
        assert_eq!(stored(&h, "T-1", "assignee").unwrap(), want, "{last}");
    }
    // 검증은 사이에 생략이 없을 때와 똑같이 차이를 알린다.
    let h = Hub::init();
    h.import(&one(kim.clone()), true).unwrap();
    h.db().execute("UPDATE issues SET assignee='Lee'", []).unwrap();
    h.import(&one(omitted), true).unwrap();
    assert!(differences(h.import(&one(kim), true)).contains("issue T-1 assignee"));
    assert_eq!(stored(&h, "T-1", "assignee").unwrap(), "Lee");
}

/// 담당자 열만 뺀 내보내기는 원본이 그대로인 것이다. 허브에서 고친 다른 칸도 남는다.
#[test]
fn l02_omitting_only_the_assignee_keeps_every_local_edit() {
    let base = |more: Value| {
        let mut row = json!({ "title": "Original", "description": "Original goal", "state": "Todo", "priority": 3, "updatedAt": "2026-03-01T00:00:00.000Z" });
        row.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        one(row)
    };
    let (kim, omitted) = (base(json!({ "assignee": "Kim" })), base(json!({})));
    let kept = |h: &Hub| ["title", "goal", "status", "priority", "assignee"].map(|column| stored(h, "T-1", column).unwrap());
    let local = ["Local", "Keep", "InProgress", "p0", "Lee"];
    let edited = || {
        let h = Hub::init();
        h.import(&kim, true).unwrap();
        h.db().execute("UPDATE issues SET title='Local', goal='Keep', status='InProgress', priority='p0', assignee='Lee'", []).unwrap();
        h
    };
    let h = edited();
    for export in [&omitted, &kim, &omitted] {
        assert_eq!(h.import(export, false).unwrap()["issuesUpdated"], 0, "{export}");
        assert_eq!(kept(&h), local, "{export}");
        // 검증은 원본이 완전히 같을 때처럼 남아 있는 차이를 알린다.
        let found = differences(h.import(export, true));
        assert!(["title", "goal", "status", "priority"].iter().all(|field| found.contains(&format!("issue T-1 {field}"))), "{found}");
        assert_eq!(kept(&h), local, "{export}");
    }
    // 고친 것이 없으면 생략한 내보내기의 검증은 통과한다.
    let h = Hub::init();
    h.import(&kim, true).unwrap();
    let report = h.import(&omitted, true).unwrap();
    assert_eq!((&report["issuesUpdated"], &report["verifyOk"]), (&json!(0), &json!(true)));

    // 원본이 정말 바뀌면 담당자를 생략해도 따르고, 허브의 담당자는 남긴다.
    let newer = base(json!({ "title": "Renamed", "state": "Done", "updatedAt": "2026-03-02T00:00:00.000Z" }));
    for verify in [false, true] {
        let h = edited();
        let report = h.import(&newer, verify).unwrap();
        assert_eq!(report["issuesUpdated"], 1);
        assert_eq!(kept(&h), ["Renamed", "Original goal", "Done", "p2", "Lee"]);
        // 이어서 담당자 열이 돌아와도 원본은 그대로다.
        h.db().execute("UPDATE issues SET status='InProgress'", []).unwrap();
        let mut back = newer.clone();
        back[0]["assignee"] = json!("Kim");
        assert_eq!(h.import(&back, false).unwrap()["issuesUpdated"], 0);
        assert_eq!(kept(&h), ["Renamed", "Original goal", "InProgress", "p2", "Lee"]);
    }
}
