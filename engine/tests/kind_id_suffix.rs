// ds04p 계약 시험 1/2: 체크리스트 항목 ID 에 영문 소문자 접미(H20a·H20c2)를 허용한다 (engine/src/kind.rs).
// Node 두 사본(plugins/project-journal/scripts/checklist.mjs, plugins/session-workflow/lib/checklist.mjs)과 같은 표를 쓴다
// (Node 시험 plugins/project-journal/tests/checklist-id-suffix.test.mjs 에 같은 VALID·INVALID 표가 있다). 구현 과제는 이 파일을 고칠 수 없다.
// ID 문법(정본): ^[A-Z][A-Z0-9]*[0-9]([a-z][a-z0-9]*)?$  — 대문자로 시작, 숫자로 끝나는 본체, 선택적 소문자 접미.
#![allow(non_snake_case)]

use dotskills::kind::{parse_checklist, Kind, Status};

const VALID: &[&str] = &["H20a", "H20c2", "H22b", "H24a", "A01", "E05", "AB12cd3", "H1b", "X9z", "H20abc"];
const INVALID: &[&str] = &[
    "H20A", "h20a", "H", "Ha", "H20-a", "H20a_", "H20aB", "20a", "한20a", "H20ａ", "H20a.", "A", "a1", "H20a-1",
];

fn line(id: &str, mark: char, tail: &str) -> String {
    format!("- [{mark}] {id} 제목 {tail}")
}

#[test]
fn valid_suffix_ids_parse_as_items() {
    for id in VALID {
        let c = parse_checklist(&format!("## 섹션\n{}\n", line(id, '~', "— kind: rust")));
        assert_eq!(c.items.len(), 1, "id {id}");
        assert_eq!(c.items[0].id, *id);
        assert_eq!(c.items[0].kind, Kind::Rust, "id {id}");
        assert_eq!(c.items[0].status, Status::Doing);
    }
}

#[test]
fn invalid_ids_stay_non_items() {
    for id in INVALID {
        let c = parse_checklist(&format!("## 섹션\n{}\n", line(id, ' ', "— kind: rust")));
        assert!(c.items.is_empty(), "id {id} 는 항목이 아니어야 한다");
    }
}

#[test]
fn suffix_item_without_kind_warns_and_reads_small() {
    let c = parse_checklist("## s\n- [ ] H20a 제목 — urgency: P1\n");
    assert_eq!(c.items.len(), 1);
    assert_eq!(c.items[0].kind, Kind::Small);
    assert_eq!(c.items[0].kind_warning.as_ref().map(|w| w.code()), Some("kind-missing"));
}

#[test]
fn suffix_item_after_reference_and_attrs() {
    let c = parse_checklist("## s\n- [ ] H20c2 제목 — after: H20a+H20b, kind: infra\n- [x] H20a a — kind: rust\n");
    assert_eq!(c.items.len(), 2);
    assert_eq!(c.items[0].after, vec!["H20a".to_string(), "H20b".to_string()]);
    assert_eq!(c.items[0].kind, Kind::Infra);
}

#[test]
fn crlf_and_bom_suffix_ids() {
    let c = parse_checklist("\u{feff}## s\r\n- [~] H20a 제목 — kind: rust\r\n- [ ] H20b 둘 — kind: rust\r\n");
    assert!(c.bom);
    assert_eq!(c.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["H20a", "H20b"]);
}

#[test]
fn id_in_code_fence_not_counted() {
    let c = parse_checklist("## s\n```\n- [~] H20a 제목 — kind: rust\n```\n");
    assert!(c.items.is_empty());
}

#[test]
fn pick_active_item_sees_suffix_ids() {
    let c = parse_checklist("## s\n- [~] H20a 가 — urgency: P0, kind: rust\n- [~] A01 나 — urgency: P2, kind: feature\n");
    let item = dotskills::kind::pick_active_item(&c).expect("진행 항목");
    assert_eq!(item.id, "H20a");
}

#[test]
fn existing_numeric_ids_unchanged() {
    let c = parse_checklist("## s\n- [ ] A01 가 — kind: feature\n- [ ] DS04 나 — kind: rust\n- [ ] E5 다 — kind: qa\n");
    assert_eq!(c.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["A01", "DS04", "E5"]);
}
