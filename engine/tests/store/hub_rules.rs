//! 같은 기획의 중복과 여덟 언어의 규칙 판정.
use dotskills::hub::intel::*;
use dotskills::hub::store::*;
use dotskills::hub::types::*;
use serde_json::{json, Value};
use tempfile::TempDir;

fn hub(config: &Value) -> (TempDir, HubStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = HubStore::open_root(dir.path()).unwrap();
    std::fs::write(store.path().with_file_name("hub.config.json"), config.to_string()).unwrap();
    (dir, store)
}

fn propose(store: &mut HubStore, title: &str, north_star: &str, nodes: Value) -> ProposeSpecResult {
    store.propose_spec(&serde_json::from_value(json!({ "title": title, "northStar": north_star, "nodes": nodes })).unwrap()).unwrap()
}

/// 규칙 하나를 둔 허브에 결정을 제안하면 충돌하는가.
fn clashes(config: &Value, rule: &str, wish: &str) -> bool {
    let (_dir, mut store) = hub(config);
    let _ = propose(&mut store, "One", "Alpha", json!([{ "kind": "Invariant", "title": "R1", "body": rule }]));
    let action = propose(&mut store, "Two", "Beta", json!([{ "kind": "Decision", "title": "D1", "body": wish }])).action;
    action == ProposeAction::ConflictDetected
}

fn assert_duplicate(title: &str, north_star: &str) {
    let (_dir, mut store) = hub(&json!({}));
    let first = propose(&mut store, title, north_star, json!([])).spec.unwrap().id;
    let again = propose(&mut store, title, north_star, json!([]));
    assert_eq!(again.action, ProposeAction::SimilarFound, "{title}");
    assert_eq!((again.similar[0].spec_id, again.similar[0].score), (first, 1.0), "{title}");
    assert_eq!(store.list_specs().unwrap().len(), 1);

    // 보관한 명세는 중복으로 보지 않는다.
    let archive = SpecPatch { status: Some(SpecStatus::Archived), ..SpecPatch::default() };
    store.update_spec(first, &archive).unwrap();
    assert_eq!(propose(&mut store, title, north_star, json!([])).action, ProposeAction::Created, "{title}");
}

#[test]
fn d01_an_identical_unspaced_proposal_is_found() {
    for (title, north_star) in [
        ("いつでも検索", "すべてのメモを検索する"),
        ("启用离线搜索", "允许用户搜索本地笔记"),
        ("啟用離線搜尋", "允許使用者搜尋本機筆記"),
        ("いつでも 検索", "すべての メモを 検索する"),
        ("오프라인 검색", "비행기에서도 찾는다"),
        ("Offline search", "Find notes on a plane"),
    ] {
        assert_duplicate(title, north_star);
    }
}

#[test]
fn d01_an_identical_proposal_without_keywords_is_found() {
    for (title, north_star) in [("検", "索"), ("禁止", "允许"), ("がん", "の"), ("A", "B"), ("삭제 금지", "금지"), ("★", "☆")] {
        assert_duplicate(title, north_star);
    }
    // 핵심어가 없는 글은 제목과 본문이 모두 같아야 중복이다.
    let (_dir, mut store) = hub(&json!({}));
    for (title, north_star) in [("検", "索"), ("検", "査"), ("点", "索"), ("★", "☆"), ("☆", "★")] {
        assert_eq!(propose(&mut store, title, north_star, json!([])).action, ProposeAction::Created, "{title} {north_star}");
    }
}

/// 언어마다 같은 일을 허용하는 글, 금지하는 글, 금지를 부정하는 글. 부정의 첫 줄은 보고된 문장이다.
const NEGATED_BANS: &[(&str, &str, &[&str])] = &[
    ("Allow printing color reports", "Printing color reports is prohibited", &[
        "There is no ban on printing color reports", "Printing color reports isn't banned", "Printing color reports is no longer prohibited",
        "We do not forbid printing color reports", "There is no prohibition on printing color reports", "Printing color reports must not be prohibited", "Never ban printing color reports",
    ]),
    ("컬러 보고서 출력을 허용한다", "컬러 보고서 출력을 금지한다", &[
        "컬러 보고서 출력은 금지 대상이 아니다", "컬러 보고서 출력은 금지가 아닙니다", "컬러 보고서 출력은 금지된 것이 아니다", "컬러 보고서 출력은 금지사항이 아님",
    ]),
    ("カラー報告書の印刷を許可する", "カラー報告書の印刷を禁止する", &[
        "カラー報告書の印刷は禁止ではない", "カラー報告書の印刷は禁止ではありません", "カラー報告書の印刷は禁止されてはいない", "カラー報告書の印刷は禁止対象ではない",
        "カラー報告書の印刷は禁じられていない",
    ]),
    ("允许打印彩色报告", "禁止打印彩色报告", &["并非禁止打印彩色报告", "并不禁止打印彩色报告", "不是禁止打印彩色报告", "打印彩色报告并未被禁止"]),
    ("允許列印彩色報告", "禁止列印彩色報告", &["並非禁止列印彩色報告", "並不禁止列印彩色報告", "不是禁止列印彩色報告", "列印彩色報告並未被禁止"]),
    ("Permitir imprimir informes en color", "Prohibido imprimir informes en color", &[
        "No se prohíbe imprimir informes en color", "Imprimir informes en color no está prohibido", "No es prohibido imprimir informes en color",
        "Ya no se prohíbe imprimir informes en color",
    ]),
    ("Autoriser à imprimer les rapports en couleur", "Interdit d’imprimer les rapports en couleur", &[
        "Imprimer les rapports en couleur n’est pas prohibé", "Imprimer les rapports en couleur n'est pas interdit",
        "On n’interdit pas d’imprimer les rapports en couleur", "Imprimer les rapports en couleur n’est plus interdit",
    ]),
    ("Das Drucken von Farbberichten ist erlaubt", "Das Drucken von Farbberichten ist verboten", &[
        "Das Drucken von Farbberichten ist keineswegs verboten", "Das Drucken von Farbberichten ist nicht verboten",
        "Das Drucken von Farbberichten ist nicht mehr verboten", "Das Drucken von Farbberichten ist keinesfalls untersagt",
    ]),
];

#[test]
fn d02_a_negated_ban_allows_in_eight_languages() {
    let plain = json!({});
    let mut wrong = Vec::new();
    for (allow, forbid, negated) in NEGATED_BANS {
        for rule in *negated {
            for (a, b) in [(rule, allow), (allow, rule)] {
                if clashes(&plain, a, b) {
                    wrong.push(format!("오탐: {a} / {b}"));
                }
            }
            for (a, b) in [(rule, forbid), (forbid, rule)] {
                if !clashes(&plain, a, b) {
                    wrong.push(format!("미탐: {a} / {b}"));
                }
            }
        }
        assert!(clashes(&plain, forbid, allow) && !clashes(&plain, forbid, forbid) && !clashes(&plain, allow, allow), "{forbid}");
    }
    assert!(wrong.is_empty(), "{} 건\n{}", wrong.len(), wrong.join("\n"));
}

/// 부정하는 말이 곁에 있어도 금지는 금지다.
#[test]
fn d02_a_real_ban_next_to_a_negation_still_forbids() {
    for (rule, wish) in [
        ("No: ban printing color reports", "Allow printing color reports"),
        ("컬러 보고서 출력 금지, 흑백은 대상이 아니다", "컬러 보고서 출력을 허용한다"),
        ("금지 대상이 아닌 문서도 컬러 보고서 출력은 금지한다", "컬러 보고서 출력을 허용한다"),
        ("カラー報告書の印刷は禁止しなければならない", "カラー報告書の印刷を許可する"),
        ("是不是禁止打印彩色报告", "允许打印彩色报告"),
        ("No, prohibido imprimir informes en color", "Permitir imprimir informes en color"),
        ("Das Drucken von Farbberichten ist nicht erlaubt, sondern verboten", "Das Drucken von Farbberichten ist erlaubt"),
        ("고양이 출입 금지", "고양이 출입 허용"),
    ] {
        assert!(clashes(&json!({}), rule, wish), "{rule} / {wish}");
    }
    assert!(!clashes(&json!({}), "고양이 출입 금지", "고양시 출입 허용"));
}

#[test]
fn d03_vocabulary_may_contain_sentence_marks() {
    for word in ["hold!", "hold?", "hold;", "no. go", "hold", "hold+", "중지！", "停。"] {
        let text = format!("{word} report printing");
        assert!(clashes(&json!({ "forbidWords": [word] }), &text, "Allow report printing"), "forbidWords {word}");
        assert!(clashes(&json!({ "allowWords": [word] }), &text, "Never do report printing"), "allowWords {word}");
        assert!(!clashes(&json!({}), &text, "Allow report printing"), "{word}: 더하기 전에는 모르는 말이다");
    }
    // 긴 말이 짧은 말에 가려지지 않고, 사전에 없는 문장 부호는 그대로 문장을 나눈다.
    assert!(clashes(&json!({ "allowWords": ["go", "go!"] }), "go! report printing", "Never do report printing"));
    let split = "Never share passwords! Report printing is fine";
    assert!(!clashes(&json!({ "forbidWords": ["hold!"] }), split, "Allow report printing"));
    // 소문자로 바꾸면 길이가 달라지는 글자가 앞에 있어도 자리가 어긋나지 않는다.
    assert!(clashes(&json!({ "forbidWords": ["hold!"] }), "İİİİ hold! report printing", "Allow report printing"));
}
