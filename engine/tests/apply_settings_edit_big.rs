// ds11a1 계약 시험 2/3: 큰 입력·깊은 중첩·많은 요소. 스택을 넘기거나(재귀) 제곱 시간(요소마다 문서 복사)이면 실패한다.
// 따로 둔 이유: 재귀 구현이 스택 오버플로로 프로세스째 죽어도 다른 계약 시험의 결과를 가리지 않게 한다. 구현 과제는 이 파일을 고칠 수 없다.
mod settings_edit_common;

use settings_edit_common::*;
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(120);

#[test]
fn other_values_and_big_files_byte_identical() {
    // 바꾸지 않는 부분은 숫자 표기·이스케이프·키 순서·비 ASCII·원문 U+2028/U+0085/NBSP 까지 같은 바이트여야 한다(1.5MB 문자열 포함).
    let env = Env::new();
    let pad = "x".repeat(1_500_000);
    let doc = |rogue: &str, sp: &str| {
        format!(
            "{{\"n1\": 1.0, \"n2\": 1e3, \"n3\": 12345678901234567890, \"n4\": -0, \"n5\": 0.10,\n \"s1\": \"caf\\u00e9 \\/ \\\"q\\\" \\\\ \\u2028 end\",\n \"s2\": \"한글 \u{a0} \u{2028} \u{85} raw\", \"z\": {{\"b\": 1, \"a\": 2}}, \"arr\": [3, 2, 1],\n \"pad\": \"{pad}\",\n \"enabledPlugins\": {{\"rogue@x\": {rogue}, \"superpowers@claude-plugins-official\": {sp}}}, \"hooks\": {{}}, \"tail\": null}}"
        )
    };
    let started = Instant::now();
    let p = plan_ok(doc("true", "false").as_bytes(), &env);
    assert_eq!(
        p.actions,
        vec!["disable-plugin rogue@x".to_owned(), "enable-plugin superpowers@claude-plugins-official".to_owned()]
    );
    let out = String::from_utf8(p.new_bytes.expect("changes")).unwrap();
    assert!(out == doc("false", "true"), "1.5MB 문서가 글자 단위로 같지 않다");
    // 이미 정본과 같은 문서는 한 글자도 바뀌지 않는다.
    let p2 = plan_ok(out.as_bytes(), &env);
    assert_eq!(p2.new_bytes, None);
    assert!(p2.actions.is_empty());
    assert!(started.elapsed() < LIMIT, "너무 느리다: {:?}", started.elapsed());
}

#[test]
fn many_removals_finish_quickly_and_exactly() {
    // 요소마다 문서 전체를 다시 만들면(제곱 시간) 시간 한도를 넘는다. 1MB 문자열이 뒤에 붙은 2만 그룹에서 절반을 지운다.
    let env = Env::new();
    let h = fwd(&fake_home());
    let p = cmd_hook(&format!("node \"{h}/.claude/hooks/parallel-work-hook.js\""));
    let g = cmd_hook(&format!("node \"{h}/.claude/hooks/github-rate-hook.js\""));
    let (gp, gg) = (format!("{{\"hooks\": [{p}]}}"), format!("{{\"hooks\": [{g}]}}"));
    let n = 20_000;
    let pad = "y".repeat(1_000_000);
    let items: Vec<&str> = (0..n).map(|i| if i % 2 == 0 { gp.as_str() } else { gg.as_str() }).collect();
    let kept: Vec<&str> = (0..n).filter(|i| i % 2 == 1).map(|_| gg.as_str()).collect();
    let input = format!("{{\"hooks\": {{\"E\": [{}]}}, \"pad\": \"{pad}\"}}", items.join(", "));
    let want = format!("{{\"hooks\": {{\"E\": [{}]}}, \"pad\": \"{pad}\"}}", kept.join(", "));
    let started = Instant::now();
    let plan = plan_ok(input.as_bytes(), &env);
    assert_eq!(plan.actions.len(), n / 2);
    assert!(String::from_utf8(plan.new_bytes.unwrap()).unwrap() == want, "절반 제거 결과가 다르다");
    // 한 이벤트의 모든 그룹을 지우면 이벤트가 지워지고 hooks 객체는 `{}` 로 남는다.
    let all: Vec<&str> = (0..n / 2).map(|_| gp.as_str()).collect();
    let input = format!("{{\"hooks\": {{\"E\": [{}]}}, \"pad\": \"{pad}\"}}", all.join(", "));
    let plan = plan_ok(input.as_bytes(), &env);
    assert_eq!(plan.actions.len(), n / 2);
    assert!(String::from_utf8(plan.new_bytes.unwrap()).unwrap() == format!("{{\"hooks\": {{}}, \"pad\": \"{pad}\"}}"));
    assert!(started.elapsed() < LIMIT, "너무 느리다: {:?}", started.elapsed());
}

#[test]
fn deep_nesting_has_no_stack_overflow() {
    // RFC 8259 는 깊이 한도가 없다. 균형 잡힌 5만 단계 배열·객체는 오류 없이 받아 그대로 두고, 닫히지 않은 50만 단계는 오류로 끝난다.
    let env = Env::new();
    let n = 50_000;
    let arrays = format!("{{\"z\": {}{}}}", "[".repeat(n), "]".repeat(n));
    let p = plan_ok(arrays.as_bytes(), &env);
    assert_eq!((p.new_bytes, p.actions.len()), (None, 0));
    let objects = format!("{{\"z\": {}1{}}}", "{\"a\": ".repeat(n), "}".repeat(n));
    let p = plan_ok(objects.as_bytes(), &env);
    assert_eq!((p.new_bytes, p.actions.len()), (None, 0));
    let unclosed = "[".repeat(500_000);
    let e = plan_err(unclosed.as_bytes(), &env);
    assert_eq!(e.code, "settings-unparseable");
    // 깊이 안에서도 바깥 문서의 편집은 정확하다.
    let doc = |v: &str| format!("{{\"z\": {}{}, \"enabledPlugins\": {{\"rogue@m\": {v}}}}}", "[".repeat(n), "]".repeat(n));
    let plan = plan_ok(doc("true").as_bytes(), &env);
    assert!(String::from_utf8(plan.new_bytes.unwrap()).unwrap() == doc("false"));
}

#[test]
fn many_members_duplicate_detection_scales() {
    // 한 객체에 10만 개 서로 다른 키: 중복 검사가 제곱 시간이면 한도를 넘는다. 끝에 같은 키를 하나 더하면 오류다.
    let env = Env::new();
    let n = 100_000;
    let members: Vec<String> = (0..n).map(|i| format!("\"key-{i}\": {i}")).collect();
    let ok = format!("{{{}}}", members.join(", "));
    let started = Instant::now();
    let p = plan_ok(ok.as_bytes(), &env);
    assert_eq!((p.new_bytes, p.actions.len()), (None, 0));
    let dup = format!("{{{}, \"key-77\": 0}}", members.join(", "));
    assert_eq!(plan_err(dup.as_bytes(), &env).code, "settings-unparseable");
    assert!(started.elapsed() < LIMIT, "너무 느리다: {:?}", started.elapsed());
}
