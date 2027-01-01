//! 띄어 쓰지 않는 글의 검색: 한국어 조사와 복합어, 일본어·중국어, 두 색인의 동기화, v2.0.0 파일 올리기.
use dotskills::hub::intel::*;
use dotskills::hub::store::*;
use dotskills::hub::types::*;
use rusqlite::Connection;
use serde_json::{json, Value};
use tempfile::TempDir;

fn hub() -> (TempDir, HubStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = HubStore::open_root(dir.path()).unwrap();
    (dir, store)
}

fn propose(store: &mut HubStore, title: &str, north_star: &str, nodes: Value) -> ProposeSpecResult {
    store.propose_spec(&serde_json::from_value(json!({ "title": title, "northStar": north_star, "nodes": nodes })).unwrap()).unwrap()
}

/// `old` 와 관계없는 명세 하나만 있을 때 `new` 를 제안하면 `old` 만 나와야 한다.
fn finds(old: (&str, &str), new: (&str, &str)) {
    let (_dir, mut store) = hub();
    let id = propose(&mut store, old.0, old.1, json!([])).spec.unwrap().id;
    let other = json!({ "title": "Invoice export", "northStar": "Accountants download totals", "forceNew": true });
    let _ = store.propose_spec(&serde_json::from_value(other).unwrap()).unwrap();
    let result = propose(&mut store, new.0, new.1, json!([]));
    assert_eq!(result.action, ProposeAction::SimilarFound, "{old:?} / {new:?}");
    let [found] = &result.similar[..] else { panic!("{new:?}: {:?}", result.similar) };
    assert_eq!(found.spec_id, id);
    assert!(found.score >= 0.5 && found.score <= 1.0, "{}", found.score);
}

/// 색인에 `text` 를 품은 행의 수.
fn indexed(db: &Connection, text: &str) -> i64 {
    db.query_row("SELECT count(*) FROM hub_fts_trigram WHERE hub_fts_trigram MATCH ?1", [format!("\"{text}\"")], |r| r.get(0)).unwrap()
}

fn rows(db: &Connection, table: &str) -> Vec<String> {
    let mut query = db.prepare(&format!("SELECT * FROM {table} ORDER BY rowid")).unwrap();
    let width = query.column_count();
    let row = |r: &rusqlite::Row<'_>| (0..width).map(|at| r.get::<_, rusqlite::types::Value>(at)).collect::<Result<Vec<_>, _>>();
    query.query_map([], |r| Ok(format!("{:?}", row(r)?))).unwrap().map(Result::unwrap).collect()
}

const TABLES: [&str; 9] = ["specs", "spec_revisions", "nodes", "issues", "claims", "stamps", "events", "artifacts", "spec_conflicts"];

/// 지금 파일을 v2.0.0 이 만든 모양으로 되돌린다.
fn downgrade(db: &Connection) {
    for (table, event) in [("specs", "insert"), ("specs", "update"), ("specs", "delete"), ("nodes", "insert"), ("nodes", "update"), ("nodes", "delete")] {
        db.execute_batch(&format!("DROP TRIGGER {table}_trigram_{event};")).unwrap();
    }
    db.execute_batch("DROP TABLE hub_fts_trigram; UPDATE hub_meta SET value='1' WHERE key='schema_version';").unwrap();
}

#[test]
fn korean_particles_do_not_hide_a_similar_spec() {
    let old = ("사용자 인증기능 보안", "로그인 정보를 지킨다");
    finds(old, ("사용자 인증기능에서 보안을 강화", "로그인 정보를 지키기"));
    finds(old, ("인증기능으로 로그인", "보안까지 챙긴다"));
    finds(("모드에서는 결제부터", "서버까지"), ("모드 결제", "서버"));
    // 두 글자 조사는 끝 한 글자만 떼는 것으로는 찾지 못한다.
    finds(("인증기능", "보안"), ("인증기능에서", "강화"));
}

#[test]
fn korean_word_inside_a_compound_is_found() {
    finds(("결제인증모듈 설계", "승인 단계를 나눈다"), ("인증모듈 개선", "승인 속도"));
    // 겹치는 말이 복합어 속에만 있다.
    finds(("결제인증모듈", "설계"), ("인증모듈", "개선"));
    finds(("인증기능", "안전"), ("사용자인증기능", "안전"));
}

#[test]
fn unspaced_japanese_is_found() {
    finds(("新規ユーザー認証機能の導入", "安全に使える"), ("認証機能の見直し", "もっと速く"));
}

#[test]
fn unspaced_chinese_is_found_in_both_scripts() {
    finds(("禁止在离线模式启用云端支付接口", "保护用户"), ("支付接口配置", "简单"));
    finds(("離線模式認證機制", "保護使用者"), ("認證機制", "簡單"));
}

#[test]
fn two_character_words_are_found() {
    finds(("결제 한도 정책", "과소비를 막는다"), ("결제 정책", "한도"));
    finds(("認証設計", "安全"), ("認証", "安全"));
    // 복합어 가운데의 두 글자는 앞부분 찾기도 세 글자 조각도 놓친다.
    finds(("모바일결제", "빠르게"), ("결제", "빠르게"));
    finds(("新規認証", "安全"), ("認証", "安全"));
}

#[test]
fn particles_do_not_hide_a_rule_conflict() {
    let (_dir, mut store) = hub();
    let rule = json!([{ "kind": "Invariant", "title": "결제 규칙", "body": "오프라인 모드에서는 외부 결제를 금지한다" }]);
    let _ = propose(&mut store, "오프라인 보장", "비행기에서도 동작", rule);
    let wish = json!([{ "kind": "Requirement", "title": "재시도", "body": "외부 결제에서 자동 재시도를 허용한다" }]);
    let result = propose(&mut store, "구매 흐름", "끊겨도 이어진다", wish);
    assert_eq!(result.action, ProposeAction::ConflictDetected);
    assert_eq!(result.conflicts[0].kind, ConflictKind::RuleConflict);
    let approve = SpecPatch { status: Some(SpecStatus::Approved), ..SpecPatch::default() };
    assert_eq!(store.update_spec(result.spec.unwrap().id, &approve).unwrap_err().code(), "open_rule_conflict");
}

/// 규칙 하나를 둔 허브에 명세를 제안하고 승인까지 불렀을 때의 충돌 수와 승인 결과.
fn approval(rule: &str, title: &str, north_star: &str) -> (usize, Result<SpecStatus, &'static str>) {
    let (_dir, mut store) = hub();
    let _ = propose(&mut store, "One", "Alpha", json!([{ "kind": "Invariant", "title": rule, "body": "" }]));
    let result = propose(&mut store, title, north_star, json!([]));
    let approve = SpecPatch { status: Some(SpecStatus::Approved), ..SpecPatch::default() };
    let status = store.update_spec(result.spec.unwrap().id, &approve).map(|spec| spec.status).map_err(|error| error.code());
    assert_eq!(store.list_conflicts(None, None).unwrap().len(), result.conflicts.len());
    (result.conflicts.len(), status)
}

/// `이` 는 조사이기도 하고 낱말의 끝이기도 하다. 떼어 견주면 고양이 규칙이 고양시 명세의 승인을 막는다.
#[test]
fn different_nouns_never_block_an_approval() {
    for (rule, title, north_star) in [
        ("고양이 출입 금지", "지역", "고양시 출입 허용"),
        ("고양이 출입 금지", "지역", "고양시에서 출입 허용"),
        ("고양이 출입 금지", "지역", "고양에서 출입 허용"),
        ("고양이는 출입 금지", "지역", "고양시는 출입 허용"),
        ("고양시 출입 금지", "동물", "고양이 출입 허용"),
        ("전문가 상담 금지", "글", "전문을 상담 허용"),
    ] {
        assert_eq!(approval(rule, title, north_star), (0, Ok(SpecStatus::Approved)), "{rule} / {north_star}");
    }
}

#[test]
fn the_same_noun_still_blocks_an_approval() {
    for (rule, north_star) in [
        ("네트워크 호출 금지", "네트워크 호출 허용"),
        ("네트워크를 호출 금지", "네트워크에서 호출 허용"),
        ("네트워크는 호출을 금지", "네트워크를 호출까지 허용"),
        ("고양이 출입 금지", "고양이 출입 허용"),
        ("고양이는 출입 금지", "고양이를 출입 허용"),
    ] {
        assert_eq!(approval(rule, "제안", north_star), (1, Err("open_rule_conflict")), "{rule} / {north_star}");
    }
}

/// 충돌 판정은 승인을 막으므로 복합어의 일부가 같다는 이유로 넓어지면 안 된다.
#[test]
fn compound_matching_does_not_widen_rule_conflicts() {
    let (_dir, mut store) = hub();
    let rule = json!([{ "kind": "Invariant", "title": "R1", "body": "모바일결제 화면캡처 금지" }]);
    let _ = propose(&mut store, "One", "Alpha", rule);
    let wish = json!([{ "kind": "Decision", "title": "D1", "body": "결제 캡처 허용" }]);
    assert_eq!(propose(&mut store, "Two", "Beta", wish).action, ProposeAction::Created);
}

#[test]
fn v1_file_is_upgraded_without_losing_a_row() {
    let (dir, mut store) = hub();
    let rule = json!([{ "kind": "Decision", "title": "Token storage", "body": "Never cache session tokens in Redis" }]);
    let _ = propose(&mut store, "新規ユーザー認証機能の導入", "安全に使える", rule);
    let wish = json!([{ "kind": "Requirement", "title": "Faster sign-in", "body": "Allow Redis to cache session tokens" }]);
    let clash = propose(&mut store, "Sign-in latency", "Cut waiting time", wish);
    let _ = store.resolve_conflict(clash.conflicts[0].id, Resolution::Supersede, "encrypted now", "lead").unwrap();
    let issue = store.create_issue(&NewIssue { title: "결제인증모듈".into(), goal: "goal".into(), ..NewIssue::default() }).unwrap().id;
    let stamp = json!({ "stage": "R1Pass", "commitSha": "abc", "testCmd": "t", "testSummary": "ok", "reviewerModel": "b", "authorModel": "a", "verdict": "pass" });
    store.add_stamp(issue, &serde_json::from_value(stamp).unwrap()).unwrap();
    let path = store.path().to_owned();
    drop(store);

    let db = Connection::open(&path).unwrap();
    downgrade(&db);
    let snapshot = |db: &Connection| TABLES.map(|table| (table, rows(db, table)));
    let before = snapshot(&db);
    for table in ["specs", "nodes", "issues", "stamps", "events", "spec_conflicts"] {
        assert!(before.iter().any(|(name, rows)| *name == table && !rows.is_empty()), "{table}: 시험할 행이 없다");
    }
    let plain = rows(&db, "hub_fts");

    // 여러 프로세스가 함께 열어도 한 번만 올린다.
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| HubStore::open_root(dir.path()).unwrap());
        }
    });
    let store = HubStore::open_root(dir.path()).unwrap();
    assert_eq!(snapshot(&db), before);
    let version: String = db.query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |r| r.get(0)).unwrap();
    assert_eq!(version, "2");
    let mut trigram = rows(&db, "hub_fts_trigram");
    let mut plain_now = rows(&db, "hub_fts");
    assert_eq!(plain_now, plain);
    trigram.sort();
    plain_now.sort();
    assert_eq!(trigram, plain_now, "두 색인은 같은 행을 가진다");
    assert_eq!(indexed(&db, "Never cache"), 0, "대체된 규칙은 채우지 않는다");
    assert_eq!(store.similar_specs("認証機能の見直し", "もっと速く").unwrap().len(), 1);
}

#[test]
fn reopening_adds_nothing_and_a_future_version_is_refused_untouched() {
    let (dir, mut store) = hub();
    let _ = propose(&mut store, "결제인증모듈 설계", "승인 단계", json!([{ "kind": "Goal", "title": "빠른 결제", "body": "" }]));
    let db = Connection::open(store.path()).unwrap();
    let before = rows(&db, "hub_fts_trigram");
    assert_eq!(before.len(), 2);
    for _ in 0..2 {
        HubStore::open_root(dir.path()).unwrap();
    }
    assert_eq!(rows(&db, "hub_fts_trigram"), before);

    for future in ["3", "99", "", "x"] {
        db.execute("UPDATE hub_meta SET value=?1 WHERE key='schema_version'", [future]).unwrap();
        let error = HubStore::open_root(dir.path()).err().unwrap();
        assert_eq!(error.code(), "db_error");
        assert!(error.to_string().contains("unsupported hub schema_version"), "{error}");
        let kept: String = db.query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, future);
    }
    assert_eq!(rows(&db, "hub_fts_trigram"), before);
}

#[test]
fn trigram_index_follows_revise_supersede_and_delete() {
    let (_dir, mut store) = hub();
    let rule = json!([{ "kind": "Invariant", "title": "외부네트워크호출 금지", "body": "" }]);
    let old = propose(&mut store, "新規認証機能", "安全", rule).spec.unwrap().id;
    let db = Connection::open(store.path()).unwrap();
    assert_eq!((indexed(&db, "認証機能"), indexed(&db, "네트워크호출")), (1, 1));

    let change = json!({ "title": "支払画面改善", "note": "방향 전환" });
    let _ = store.revise_spec(old, &serde_json::from_value(change).unwrap()).unwrap();
    assert_eq!((indexed(&db, "認証機能"), indexed(&db, "画面改善")), (0, 1));

    let wish = json!([{ "kind": "Requirement", "title": "외부네트워크호출 허용", "body": "" }]);
    let clash = propose(&mut store, "통계 수집", "쓰임새를 안다", wish);
    assert_eq!(indexed(&db, "네트워크호출"), 2);
    let _ = store.resolve_conflict(clash.conflicts[0].id, Resolution::Supersede, "필요하다", "lead").unwrap();
    assert_eq!(indexed(&db, "네트워크호출"), 1);

    store.delete_spec(old, "x").unwrap();
    store.delete_spec(clash.spec.unwrap().id, "x").unwrap();
    assert!(rows(&db, "hub_fts_trigram").is_empty());
}

#[test]
fn query_syntax_and_long_text_are_only_text() {
    let (_dir, mut store) = hub();
    let odd = r#"인증기능 "AND" (결제*) OR NOT title:認証機能 ^支付接口 NEAR(a, 2) - + {x} ' ; --"#;
    let id = propose(&mut store, odd, odd, json!([])).spec.unwrap().id;
    assert_eq!(store.similar_specs(odd, odd).unwrap()[0].spec_id, id);
    for text in ["\"", "\"\"\"", "*", "(", "AND", "認証\"機能", "\"인증기능", "title:", "한", "-결제"] {
        store.similar_specs(text, text).unwrap();
    }
    // 세 글자 조각이 수천 개인 질의도 FTS5 한도에 걸리지 않는다.
    let long: String = (0..4000u32).filter_map(|n| char::from_u32(0x4e00 + n * 5)).collect();
    store.similar_specs("인증기능", &long).unwrap();
}
