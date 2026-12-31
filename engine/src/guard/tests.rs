//! 1회 읽기가 옛 2회 읽기와 같은 답을 내는지, 장부를 한 번만 읽어도 판정이 같은지 본다.
use super::json::{self, Checked};
use super::ledger::Ledger;
use super::ProjectConfig;
use serde_json::Value;
use std::hint::black_box;
use std::time::Instant;

/// 옛 구조: `Value` 로 한 번, 키를 모두 남기는 나무로 또 한 번 읽는다. 견줄 기준으로만 둔다.
mod two_pass {
    use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
    use serde_json::Value;

    enum Node { Scalar, Array(Vec<Node>), Object(Vec<(String, Node)>) }
    impl<'de> Deserialize<'de> for Node {
        fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            struct V;
            impl<'de> Visitor<'de> for V {
                type Value = Node;
                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("JSON") }
                fn visit_bool<E: Error>(self, _: bool) -> Result<Node, E> { Ok(Node::Scalar) }
                fn visit_i64<E: Error>(self, _: i64) -> Result<Node, E> { Ok(Node::Scalar) }
                fn visit_u64<E: Error>(self, _: u64) -> Result<Node, E> { Ok(Node::Scalar) }
                fn visit_f64<E: Error>(self, _: f64) -> Result<Node, E> { Ok(Node::Scalar) }
                fn visit_str<E: Error>(self, _: &str) -> Result<Node, E> { Ok(Node::Scalar) }
                fn visit_unit<E: Error>(self) -> Result<Node, E> { Ok(Node::Scalar) }
                fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Node, A::Error> {
                    let mut v = Vec::new(); while let Some(x) = a.next_element()? { v.push(x); } Ok(Node::Array(v))
                }
                fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Node, A::Error> {
                    let mut v = Vec::new(); while let Some(x) = a.next_entry()? { v.push(x); } Ok(Node::Object(v))
                }
            }
            d.deserialize_any(V)
        }
    }
    fn duplicate(node: &Node) -> Option<String> {
        match node {
            Node::Scalar => None,
            Node::Array(items) => items.iter().find_map(duplicate),
            Node::Object(items) => {
                let mut keys = std::collections::HashSet::new();
                items.iter().find(|(key, _)| !keys.insert(key)).map(|(key, _)| key.clone()).or_else(|| items.iter().find_map(|(_, value)| duplicate(value)))
            }
        }
    }
    pub fn parse(text: &str) -> serde_json::Result<(Value, Option<String>)> {
        let text = text.trim_start_matches('\u{feff}');
        let value = serde_json::from_str(text)?;
        let node: Node = serde_json::from_str(text)?;
        Ok((value, duplicate(&node)))
    }
}

fn assert_same(text: &str) {
    let new = json::parse(text).map(|Checked { value, duplicate_key }| (value, duplicate_key)).map_err(|e| e.to_string());
    assert_eq!(new, two_pass::parse(text).map_err(|e| e.to_string()), "입력: {text}");
}

/// 정해진 씨앗의 난수(xorshift). 실패가 늘 같은 입력에서 다시 난다.
struct Rng(u64);
impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

fn random_json(rng: &mut Rng, depth: usize) -> String {
    const SCALARS: [&str; 12] = ["null", "true", "false", "0", "-7", "18446744073709551615", "1.5e3", "-0.0", "\"\"", "\"한글\"", "\"\\u0061\\n\"", "1e400"];
    const KEYS: [&str; 5] = ["a", "b", "\\u0061", "한", ""];
    match rng.below(if depth == 0 { 1 } else { 3 }) {
        0 => { let n = if rng.below(20) == 0 { 12 } else { 11 }; SCALARS[rng.below(n)].to_string() }
        1 => { let n = rng.below(4); format!("[{}]", (0..n).map(|_| random_json(rng, depth - 1)).collect::<Vec<_>>().join(",")) }
        _ => { let n = rng.below(4); format!("{{{}}}", (0..n).map(|_| format!("\"{}\": {}", KEYS[rng.below(5)], random_json(rng, depth - 1))).collect::<Vec<_>>().join(", ")) }
    }
}

#[test]
fn one_pass_matches_two_passes() {
    let deep = |n: usize| format!("{}{}", "[".repeat(n), "]".repeat(n));
    for text in ["", " ", "\u{feff}{}", "\u{feff}\u{feff}[]", "{} x", "{", "[1,]", "{\"a\":1,}", "\"\\ud800\"", "01", "nul", "{\"a\":1,\"a\":2", "{1:2}", &deep(127), &deep(128), &deep(200)] {
        assert_same(text);
    }
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let (mut duplicates, mut errors) = (0, 0);
    for _ in 0..20_000 {
        let mut text = random_json(&mut rng, 4);
        if rng.below(10) == 0 { let at = rng.below(text.chars().count() + 1); text = text.chars().take(at).collect(); }
        assert_same(&text);
        match json::parse(&text) { Err(_) => errors += 1, Ok(c) if c.duplicate_key.is_some() => duplicates += 1, Ok(_) => {} }
    }
    assert!(duplicates > 500 && errors > 500, "중복 {duplicates}건·오류 {errors}건으로는 경계를 보지 못한다");
}

#[test]
fn duplicate_key_order_is_outer_first_then_left_to_right() {
    let key = |text: &str| json::parse(text).unwrap().duplicate_key;
    assert_eq!(key(r#"{"x":{"in":1,"in":2},"out":1,"out":2}"#).as_deref(), Some("out"));
    assert_eq!(key(r#"[{"b":1,"b":1},{"a":1,"a":1}]"#).as_deref(), Some("b"));
    assert_eq!(key(r#"{"a":{"n":1,"n":1},"b":1}"#).as_deref(), Some("n"));
    assert_eq!(key(r#"{"a":1,"\u0061":2}"#).as_deref(), Some("a"));
    assert_eq!(key(r#"{"a":{"k":1},"b":{"k":1}}"#), None);
}

#[test]
fn project_config_keeps_error_codes_and_their_order() {
    let code = |text: &str| ProjectConfig::parse(text).map(|_| "ok").unwrap_or_else(|e| e.code);
    for (text, expected) in [
        (r#"{"version":1,"impl_paths":["src/**"]}"#, "ok"),
        ("\u{feff}{\"version\":1,\"impl_paths\":[]}", "ok"),
        (r#"{"version":1,"version":1"#, "parse"),
        (r#"[]"#, "parse"),
        (r#"[{"a":1,"a":1}]"#, "duplicate-key"),
        (r#"{"version":2,"version":1,"nope":1}"#, "duplicate-key"),
        (r#"{"version":1,"impl_paths":[],"tools":{"t":{"k":1,"k":2}}}"#, "duplicate-key"),
        (r#"{"nope":1}"#, "unknown-key"),
        (r#"{"version":1}"#, "missing-key"),
        (r#"{"version":1.0,"impl_paths":[]}"#, "bad-version"),
        (r#"{"version":1,"impl_paths":[""]}"#, "bad-pattern"),
    ] { assert_eq!(code(text), expected, "{text}"); }
}

#[test]
fn ledger_reads_each_file_once_and_prefers_the_primary() {
    let dir = tempfile::tempdir().unwrap();
    let write = |name: &str, text: &str| { let path = dir.path().join(name); std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, text).unwrap(); };
    let (a, b) = ("a".repeat(40), "b".repeat(40));
    assert_eq!(Ledger::open_dir(dir.path()).unwrap().check("t1", true), Err("task-unknown"));

    write("tasks.json", &format!("\u{feff}{}", serde_json::json!({"tasks": {"t1": {"state": "running"}, "t2": {"state": "landed"}, "same": {"state": "dropped", "contractCommits": [b]}}})));
    write("archive/broken.json", "{");
    write("archive/old.json", &serde_json::json!({"tasks": {"t3": {"state": "landed", "contractCommits": [a, "short"]}, "same": {"state": "landed", "contractCommits": [b]}}}).to_string());
    write("archive/notes.txt", "{}");
    let ledger = Ledger::open_dir(dir.path()).unwrap();
    assert_eq!(ledger.check("t1", false), Ok(()));
    assert_eq!((ledger.check("t2", false), ledger.check("t2", true)), (Err("task-not-active"), Ok(())));
    assert_eq!(ledger.check("t3", true), Ok(()));
    assert!(ledger.proves_contract(&a.to_uppercase()));
    assert!(!ledger.proves_contract(&b), "본 장부의 같은 id 가 보관본을 가린다");
    assert!(!ledger.proves_contract("short"));

    // 한 번 읽은 뒤에는 파일이 바뀌어도 다시 읽지 않는다. 새로 열면 새 내용을 본다.
    write("tasks.json", "{");
    write("archive/old.json", "{");
    assert_eq!((ledger.check("t1", false), ledger.check("t3", true)), (Ok(()), Ok(())));
    assert_eq!(Ledger::open_dir(dir.path()).err(), Some("ledger-unreadable"));
    write("tasks.json", r#"{"tasks": []}"#);
    assert_eq!(Ledger::open_dir(dir.path()).err(), Some("ledger-unreadable"));
}

/// cargo test --release --lib guard::tests::bench -- --ignored --nocapture
#[test]
#[ignore = "측정용"]
fn bench_one_pass_against_two_passes() {
    let config = |paths: usize| serde_json::json!({
        "version": 1, "name": "sample", "impl_paths": (0..paths).map(|i| format!("crates/part-{i}/src/**")).collect::<Vec<_>>(),
        "exempt_paths": ["**/tests/**"], "tools": {"lint": {"args": ["--all"], "retry": 2}},
    }).to_string();
    for (label, paths, rounds) in [("작은 설정", 4, 20_000), ("큰 설정", 2_000, 200)] {
        let text = config(paths);
        let median = |run: &dyn Fn()| {
            let mut times: Vec<_> = (0..21).map(|_| { let t = Instant::now(); for _ in 0..rounds { run(); } t.elapsed().as_nanos() as f64 / rounds as f64 / 1000.0 }).collect();
            times.sort_by(f64::total_cmp);
            times[10]
        };
        let old = median(&|| { black_box::<(Value, Option<String>)>(two_pass::parse(black_box(&text)).unwrap()); });
        let new = median(&|| { black_box(json::parse(black_box(&text)).unwrap().value); });
        println!("{label} {}B: 2회 {old:.2}µs → 1회 {new:.2}µs ({:.0}%)", text.len(), (new / old - 1.0) * 100.0);
    }
}
