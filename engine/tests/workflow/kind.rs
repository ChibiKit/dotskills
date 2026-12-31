// ds04 계약 시험 1/2: CHECKLIST.md 항목 파서와 `kind`(engine/src/kind.rs). project-journal 의 Node 파서와 같은 골든을 같은 결과로 읽는다.
// 공용 골든: tests/golden/checklist_kind.md · checklist_kind.expected.json (Node 시험 plugins/project-journal/tests/checklist-kind.test.mjs 도 쓴다).
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]

use dotskills::kind::{parse_checklist, pick_active_item, Checklist, Kind, KindWarning, Status};
use serde_json::{json, Value};
use std::path::Path;

fn golden(name: &str) -> String {
    std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(name)).unwrap()
}

fn status_str(s: Status) -> &'static str {
    match s {
        Status::Todo => "todo",
        Status::Doing => "doing",
        Status::Done => "done",
        Status::Blocked => "blocked",
    }
}

fn rows(c: &Checklist) -> Vec<Value> {
    c.items
        .iter()
        .map(|it| {
            json!({
                "index": it.index, "id": it.id, "status": status_str(it.status), "title": it.title,
                "section": it.section, "kind": it.kind.as_str(), "warning": it.kind_warning.as_ref().map(|w| w.code()),
            })
        })
        .collect()
}

fn strip_index(v: &[Value]) -> Vec<Value> {
    v.iter().map(|r| { let mut r = r.clone(); r.as_object_mut().unwrap().remove("index"); r }).collect()
}

#[test]
fn kind_values_table() {
    let names = ["feature", "copy", "qa", "release", "desktop", "rust", "infra", "small"];
    assert_eq!(Kind::ALL.iter().map(|k| k.as_str()).collect::<Vec<_>>(), names);
    for (k, n) in Kind::ALL.iter().zip(names) {
        assert_eq!(Kind::parse(n), Some(*k));
        assert_eq!(Kind::parse(&n.to_uppercase()), Some(*k), "{n}");
        assert_eq!(Kind::parse(&format!("  {n}\t")), Some(*k));
        let mut cap = n.to_string();
        cap[..1].make_ascii_uppercase();
        assert_eq!(Kind::parse(&cap), Some(*k));
    }
    for bad in ["", " ", "\n", "featur", "features", "feature copy", "feature,copy", "feature\ncopy", "기능", "Ｆeature", "feature ", "f", "kind: feature", "small2"] {
        let want = if bad == "feature " { Some(Kind::Feature) } else { None }; // 앞뒤 공백은 잘라서 읽는다
        assert_eq!(Kind::parse(bad), want, "{bad:?}");
    }
}

#[test]
fn golden_parse_matches_expected() {
    let want: Value = serde_json::from_str(&golden("checklist_kind.expected.json")).unwrap();
    let c = parse_checklist(&golden("checklist_kind.md"));
    assert_eq!(c.title.as_deref(), want["title"].as_str());
    assert_eq!(c.goal.as_deref(), want["goal"].as_str());
    assert_eq!(c.updated.as_deref(), want["updated"].as_str());
    assert_eq!((c.bom, c.eol.as_str()), (want["bom"].as_bool().unwrap(), want["eol"].as_str().unwrap()));
    let got = rows(&c);
    let want_items = want["items"].as_array().unwrap();
    assert_eq!(got.len(), want_items.len());
    for (g, w) in got.iter().zip(want_items) {
        assert_eq!(g, w, "{}", w["id"]);
    }
}

#[test]
fn crlf_bom_variants_same_result() {
    let md = golden("checklist_kind.md");
    let base = strip_index(&rows(&parse_checklist(&md)));
    for (variant, bom, eol) in [
        (md.replace('\n', "\r\n"), false, "\r\n"),
        (format!("\u{feff}{md}"), true, "\n"),
        (format!("\u{feff}{}", md.replace('\n', "\r\n")), true, "\r\n"),
    ] {
        let c = parse_checklist(&variant);
        assert_eq!((c.bom, c.eol.as_str()), (bom, eol));
        assert_eq!(strip_index(&rows(&c)), base);
        assert!(c.items.iter().all(|i| !i.title.contains('\r') && i.attrs.iter().all(|(k, v)| !k.contains('\r') && !v.contains('\r'))));
    }
}

#[test]
fn old_item_reads_as_small_warns() {
    let c = parse_checklist("## 엔진\n- [~] E01 옛 항목 — mode: solo\n- [ ] E02 속성 없음\n- [x] E03 새 항목 — kind: qa\n");
    let w: Vec<_> = c.items.iter().map(|i| (i.id.as_str(), i.kind, i.kind_warning.clone())).collect();
    assert_eq!(w[0], ("E01", Kind::Small, Some(KindWarning::Missing)));
    assert_eq!(w[1], ("E02", Kind::Small, Some(KindWarning::Missing)));
    assert_eq!(w[2], ("E03", Kind::Qa, None));
    assert_eq!(KindWarning::Missing.code(), "kind-missing");
}

#[test]
fn invalid_kind_reads_small_distinct_warning() {
    let c = parse_checklist("## x\n- [ ] A01 철자 — kind: featur\n- [ ] A02 빈 값 — kind: \n- [ ] A03 여러 값 — kind: feature copy\n- [ ] A04 한글 — kind:   기능  \n- [ ] A05 대문자 — kind: COPY\n- [ ] A06 공백 — kind:   qa  \n");
    let got: Vec<_> = c.items.iter().map(|i| (i.kind, i.kind_warning.clone())).collect();
    assert_eq!(got[0], (Kind::Small, Some(KindWarning::Invalid("featur".into()))));
    assert_eq!(got[1], (Kind::Small, Some(KindWarning::Invalid(String::new()))));
    assert_eq!(got[2], (Kind::Small, Some(KindWarning::Invalid("feature copy".into()))));
    assert_eq!(got[3], (Kind::Small, Some(KindWarning::Invalid("기능".into())))); // 값은 앞뒤 공백을 자른 채 담는다
    assert_eq!(got[4], (Kind::Copy, None));
    assert_eq!(got[5], (Kind::Qa, None));
    assert_eq!(KindWarning::Invalid("x".into()).code(), "kind-invalid");
    // 같은 키가 두 번이면 마지막 값(Node 의 Object.fromEntries 와 같다).
    let d = parse_checklist("## x\n- [ ] A01 두 번 — kind: qa, kind: desktop\n- [ ] A02 두 번 — kind: bogus, kind: copy\n");
    assert_eq!((d.items[0].kind, d.items[1].kind), (Kind::Desktop, Kind::Copy));
    assert_eq!(d.items[0].attr("kind"), Some("desktop"));
    assert_eq!(d.items[0].attr("mode"), None);
}

#[test]
fn RF5_hangul_checklist_item_roundtrip() {
    let md = golden("checklist_kind.md");
    let lines: Vec<&str> = md.split('\n').collect();
    let c = parse_checklist(&md);
    // 같은 키가 없는 항목은 render() 가 원래 줄과 한 글자도 다르지 않다(한글·이모지·제목 안의 구분자·끝 공백 포함).
    let exact = ["Z01", "F01", "F02", "F03", "F04", "F05", "F06", "F07", "F08", "O01", "O02", "O03", "O04", "O05", "O06", "O08", "O09", "O10", "O11", "B01", "B02", "B04", "B05", "A1B2", "E10", "E11", "E12", "E13"];
    for id in exact {
        let it = c.items.iter().find(|i| i.id == id).unwrap();
        assert_eq!(it.render(), lines[it.index], "{id}");
    }
    // 모든 항목: render → 다시 읽기 → 같은 항목(키 중복은 첫 위치에 마지막 값으로 합쳐진다).
    for it in &c.items {
        let again = parse_checklist(&format!("## {}\n{}\n", it.section.clone().unwrap_or_default(), it.render()));
        assert_eq!(again.items.len(), 1, "{}", it.id);
        let a = &again.items[0];
        assert_eq!((&a.id, a.status, &a.title, a.kind, &a.kind_warning), (&it.id, it.status, &it.title, it.kind, &it.kind_warning), "{}", it.id);
    }
    let o07 = c.items.iter().find(|i| i.id == "O07").unwrap();
    assert_eq!(o07.render(), "- [ ] O07 같은 키 두 번 — kind: desktop");
    let b02 = c.items.iter().find(|i| i.id == "B02").unwrap();
    assert!(b02.title.chars().count() > 250 && b02.render().ends_with(" — kind: feature"));
    let b01 = c.items.iter().find(|i| i.id == "B01").unwrap();
    assert_eq!(b01.title, "🚀 이모지와 한글 제목 ✓");
    // 표식: 상태마다 한 글자.
    for (mark, st) in [(' ', Status::Todo), ('~', Status::Doing), ('x', Status::Done), ('!', Status::Blocked)] {
        let it = &parse_checklist(&format!("## s\n- [{mark}] A01 제목 — kind: qa\n")).items[0];
        assert_eq!(it.status, st);
        assert_eq!(it.render(), format!("- [{mark}] A01 제목 — kind: qa"));
    }
}

#[test]
fn parse_edge_inputs() {
    let e = parse_checklist("");
    assert!(e.items.is_empty() && !e.bom && e.eol == "\n" && e.title.is_none());
    let b = parse_checklist("\u{feff}");
    assert!(b.items.is_empty() && b.bom);
    // 줄바꿈이 섞이면 \r\n 이 하나라도 있는 파일은 CRLF 로 본다. 제목·속성에 \r 이 남지 않는다.
    let m = parse_checklist("## x\n- [ ] A01 가 — kind: qa\r\n- [ ] A02 나\n");
    assert_eq!(m.eol, "\r\n");
    assert_eq!((m.items[0].title.as_str(), m.items[0].kind, m.items[1].title.as_str()), ("가", Kind::Qa, "나"));
    // Node 정규식의 `.` 은 \n \r U+2028 U+2029 를 못 넘고, `\s` 는 NBSP·전각 공백도 공백으로 본다. 같은 결과여야 한다.
    for t in ["- [ ] A01 가\u{2028}나 — kind: qa", "- [ ] A01 가\rB — kind: qa", "- [ ] A01 가 — kind: qa\u{2029}"] {
        assert!(parse_checklist(t).items.is_empty(), "{t:?}");
    }
    assert_eq!(parse_checklist("- [ ] A01 가\u{a0}").items[0].title, "가\u{a0}");
    let n = parse_checklist("## 섹션\u{a0}\n- [ ] A01 x");
    assert_eq!(n.items[0].section.as_deref(), Some("섹션"));
    assert_eq!(parse_checklist("# 제목\u{a0}\u{3000}\n").title.as_deref(), Some("제목"));
    // 울타리가 닫히지 않으면 그 뒤는 모두 울타리 안이다.
    let f = parse_checklist("## x\n- [ ] A01 앞 — kind: qa\n```\n- [ ] A02 뒤 — kind: qa\n## y\n- [ ] A03 뒤 — kind: qa\n");
    assert_eq!(f.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["A01"]);
    // 머리말은 첫 `#`·`목표:`·`갱신:` 만, 섹션 앞에서만.
    let h = parse_checklist("# 제목 하나\n# 둘째 제목\n목표: 가\n목표: 나\n갱신: 2026-11-09\n## 섹션\n목표: 섹션 안은 아님\n");
    assert_eq!((h.title.as_deref(), h.goal.as_deref(), h.updated.as_deref()), (Some("제목 하나"), Some("가"), Some("2026-11-09")));
}

#[test]
fn pick_active_item_rules() {
    let pick = |t: &str| pick_active_item(&parse_checklist(t)).map(|i| i.id.clone());
    // 골든: 진행 중은 F01(P1) F05(P0) F06(P2) O02(P2) → P0 인 F05.
    assert_eq!(pick(&golden("checklist_kind.md")).as_deref(), Some("F05"));
    // urgency 같으면 이 항목을 기다리는 미완료 항목이 많은 쪽, 그다음 파일 순서.
    assert_eq!(pick("## s\n- [~] A01 a\n- [~] A02 b\n- [ ] A03 c — after: A02\n").as_deref(), Some("A02"));
    assert_eq!(pick("## s\n- [~] A01 a\n- [~] A02 b\n").as_deref(), Some("A01"));
    // 기다리는 쪽이 이미 끝났으면 세지 않는다. after 의 중복·공백은 한 번으로.
    assert_eq!(pick("## s\n- [~] A01 a\n- [~] A02 b\n- [x] A03 c — after: A02\n").as_deref(), Some("A01"));
    assert_eq!(pick("## s\n- [~] A01 a\n- [~] A02 b\n- [ ] A03 c — after: A01+A01\n- [ ] A04 d — after: A02 + A01\n").as_deref(), Some("A01"));
    // urgency: 대소문자 무시, 모르는 값은 P2.
    assert_eq!(pick("## s\n- [~] A01 a — urgency: P2\n- [~] A02 b — urgency: p1\n").as_deref(), Some("A02"));
    assert_eq!(pick("## s\n- [~] A01 a — urgency: P9\n- [~] A02 b — urgency: urgent\n- [~] A03 c — urgency: P3\n").as_deref(), Some("A01"));
    // 진행 중이 없으면 None(할 일·완료·막힘만, 빈 목록).
    assert_eq!(pick("## s\n- [ ] A01 a\n- [x] A02 b\n- [!] A03 c\n"), None);
    assert_eq!(pick(""), None);
    let c = parse_checklist("## s\n- [~] A01 a — urgency: P1\n");
    assert_eq!(c.items[0].urgency(), 1);
    assert_eq!(parse_checklist("## s\n- [~] A01 a\n").items[0].urgency(), 2);
    assert_eq!(parse_checklist("## s\n- [~] A01 a — after: B01+B02\n").items[0].after, vec!["B01".to_string(), "B02".to_string()]);
}

#[test]
fn parse_never_panics() {
    let big_line = format!("- [ ] A01 {} — kind: qa\n", "가".repeat(2_000_000));
    let many = "- [~] A01 x — after: ".to_string() + &"B01+".repeat(50_000) + "\n";
    let cases: Vec<String> = vec![
        "\0".into(), "- [".into(), "- [ ] ".into(), "- [ ] A01".into(), "- [ ] A01 ".into(), "- [ ] A01 —".into(), "- [ ] A01 제목 — ".into(),
        "- [ ] A01 제목 — :".into(), "- [ ] A01 제목 — kind".into(), "- [ ] A01 제목 — kind:".into(), "```".into(), "~~~\n~~~\n```".into(),
        "\u{feff}\u{feff}## x".into(), "\r\r\n\r".into(), "## ".into(), "#".into(), "목표:".into(), "- [ ] A01 \u{2028}제목 — kind: qa\u{85}".into(),
        "- [ ] A01 제목 — kind: qa, , , :, a:".into(), "- [~] A01 x\n".repeat(100_000), big_line, many,
    ];
    for t in &cases {
        let c = parse_checklist(t);
        let _ = pick_active_item(&c);
        for it in &c.items {
            let _ = it.render();
        }
    }
}
