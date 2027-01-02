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

/// `old` 만 있을 때 `new` 를 제안한 결과.
fn proposed(old: (&str, &str), new: (&str, &str)) -> ProposeSpecResult {
    let (_dir, mut store) = hub();
    let _ = propose(&mut store, old.0, old.1, json!([]));
    propose(&mut store, new.0, new.1, json!([]))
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

/// 히라가나와 `要` 는 낱말을 잇는 글자이기도 해서, 나누기만 하면 이 말들은 사라진다.
#[test]
fn a_title_made_of_joining_characters_is_found() {
    for (old, new, phrase) in [
        (("お知らせ一覧", "通知"), ("お知らせ", "お知らせ"), "お知らせ"),
        (("お知らせ", "一覧を表示"), ("お知らせ", "内容を更新"), "お知らせ"),
        (("文档摘要管理", "系统"), ("摘要", "摘要"), "摘要"),
        (("線上摘要匯出", "檔案"), ("摘要", "摘要"), "摘要"),
    ] {
        // 어느 쪽을 먼저 만들어도 같다.
        for (old, new) in [(old, new), (new, old)] {
            let result = proposed(old, new);
            assert_eq!(result.action, ProposeAction::SimilarFound, "{old:?} / {new:?}");
            assert!(result.similar[0].score > 0.0 && result.similar[0].score <= 1.0);
            assert!(result.similar[0].shared.iter().any(|word| word == phrase), "{:?}", result.similar);
        }
    }
    // 제목의 일부가 같은 것은 똑같은 제목보다 낮게 적는다.
    assert!(proposed(("お知らせ一覧", "通知"), ("お知らせ", "内容を更新")).similar[0].score < 1.0);
    // 조사뿐인 말과 관계없는 말은 나오지 않는다.
    for (old, new) in [(("お知らせ一覧", "通知"), ("から", "内容を更新")), (("お知らせ", "一覧を表示"), ("ログイン", "内容を更新")), (("文档摘要管理", "系统"), ("支付", "付款"))] {
        assert_eq!(proposed(old, new).action, ProposeAction::Created, "{old:?} / {new:?}");
    }
}

#[test]
fn a_short_title_is_found_from_a_longer_compound() {
    for (one, other) in [(("결제", "결제를 한다"), ("모바일결제", "모바일결제를 한다")), (("認証", "認証"), ("新規認証機能", "新規認証機能"))] {
        for (old, new) in [(one, other), (other, one)] {
            assert_eq!(proposed(old, new).action, ProposeAction::SimilarFound, "{old:?} / {new:?}");
        }
    }
}

#[test]
fn titles_of_different_symbols_are_different() {
    assert_eq!(proposed(("📚", "도서 검색"), ("🚚", "도서 반납")).action, ProposeAction::Created);
    let same = proposed(("📚", "도서 검색"), (" 📚 ", "창고 정리"));
    assert_eq!((same.action, same.similar[0].score), (ProposeAction::SimilarFound, 1.0));
}

/// 같은 글을 완성형(NFC)과 분해형(NFD)으로 적은 것.
#[test]
fn composed_and_decomposed_text_are_the_same() {
    let apart = "\u{1106}\u{1169}\u{1107}\u{1161}\u{110b}\u{1175}\u{11af}\u{1100}\u{1167}\u{11af}\u{110c}\u{1166}";
    for (old, new) in [
        (("모바일결제", "결제"), (apart, "\u{1100}\u{1167}\u{11af}\u{110c}\u{1166}")),
        ((apart, "빠르게"), ("결제", "빠르게")),
        (("がめん設計", "画面"), ("か\u{3099}めん設計", "画面")),
        (("Año nuevo", "Ventas"), ("An\u{303}o nuevo", "Ventas")),
    ] {
        for (old, new) in [(old, new), (new, old)] {
            assert_eq!(proposed(old, new).action, ProposeAction::SimilarFound, "{old:?} / {new:?}");
        }
    }
    // 저장한 글은 적은 그대로다.
    assert_eq!(proposed(("x", "y"), (apart, "z")).spec.unwrap().title, apart);
    // 규칙 충돌도 표기가 달라 비켜 가지 못한다.
    let (rule, wish) = ("네트워크 호출 금지", "\u{1102}\u{1166}\u{1110}\u{1173}\u{110b}\u{116f}\u{110f}\u{1173} 호출 허용");
    assert_eq!(approval(rule, "제안", wish), (1, Err("open_rule_conflict")));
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
    let stamp = json!({ "stage": "R1Pass", "commitSha": "abc1234", "testCmd": "t", "testSummary": "ok", "reviewerModel": "b", "authorModel": "a", "verdict": "pass" });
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

/// 한쪽은 글자와 부호를 나누어 적었다. 같은 글자이므로 같은 명세로 본다.
#[test]
fn decomposed_letters_of_any_script_still_match() {
    for (whole, apart) in [
        ("Åsa", "A\u{30a}sa"),
        ("Dvořák", "Dvor\u{30c}a\u{301}k"),
        ("Việt", "Vie\u{302}\u{323}t"),
        ("Αθήνα", "Αθη\u{301}να"),
        ("Йод", "И\u{306}од"),
        ("결제", "\u{1100}\u{1167}\u{11af}\u{110c}\u{1166}"),
        ("ガイド", "カ\u{3099}イト\u{3099}"),
    ] {
        finds((whole, "Orchard"), (apart, "Skyline"));
        finds((apart, "Orchard"), (whole, "Skyline"));
    }
}
