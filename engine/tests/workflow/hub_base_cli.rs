//! 명령줄도 API 와 같이, 읽은 뒤로 바뀐 명세에는 쓰지 않는다(`--base-version`·`--base-nodes`).
use super::hub_cli::{run_cli, Hub};
use serde_json::{json, Value};

const NEW: &str = "spec create --title Checkout --north-star Once";

fn read(h: &Hub) -> Value {
    h.ok("spec show SPEC-1")
}

fn version(h: &Hub) -> i64 {
    read(h)["spec"]["version"].as_i64().unwrap()
}

/// `spec show` 로 읽은 노드를 `--base-nodes` 의 값으로 바꾼다.
fn nodes(seen: &Value) -> String {
    let nodes = seen["nodes"].as_array().unwrap().iter();
    Value::Object(nodes.map(|node| (node["id"].as_str().unwrap().to_owned(), node["updatedAt"].clone())).collect()).to_string()
}

/// 거절되면 지금 판을 알린다.
#[track_caller]
fn stale(h: &Hub, command: &str) {
    let error = h.err(command, "STALE_BRIEF");
    assert_eq!(error["currentVersion"], version(h), "{command}: {error}");
}

fn add(h: &Hub, title: &str) {
    h.ok(&format!("spec add-node SPEC-1 --kind Goal --title {title} --body b"));
}

#[test]
fn two_revisions_from_one_read_keep_only_the_first() {
    let h = Hub::init();
    h.ok(NEW);
    h.ok("spec revise SPEC-1 --title First --note n --base-version 1");
    stale(&h, "spec revise SPEC-1 --title Second --note n --base-version 1");
    let now = read(&h);
    assert_eq!((&now["spec"]["title"], &now["spec"]["version"]), (&json!("First"), &json!(2)));
    h.ok("spec revise SPEC-1 --title Second --note n --base-version 2");
    // 판을 밝히지 않은 호출은 전과 같다.
    h.ok("spec revise SPEC-1 --title Third --note n");
}

#[test]
fn an_approval_covers_only_what_was_read() {
    let h = Hub::init();
    h.ok(NEW);
    add(&h, "Seen");
    let seen = nodes(&read(&h));
    add(&h, "Unseen");
    stale(&h, &format!("spec approve SPEC-1 --base-version 1 --base-nodes {seen}"));
    stale(&h, "spec approve SPEC-1 --base-version 1");
    let now = read(&h);
    assert_eq!(now["spec"]["status"], "draft");
    h.ok(&format!("spec approve SPEC-1 --base-version {} --base-nodes {}", version(&h), nodes(&now)));
    stale(&h, "spec approve SPEC-1 --base-version 1");
}

#[test]
fn a_block_added_from_an_old_read_is_refused() {
    let h = Hub::init();
    h.ok(NEW);
    let node = |title: &str, base: &str| format!("spec add-node SPEC-1 --kind Goal --title {title} --body b {base}");
    h.ok(&node("One", "--base-version 1"));
    assert_eq!(version(&h), 2, "판을 밝힌 편집은 판을 올려 같은 판을 본 다음 편집을 막는다");
    stale(&h, &node("Two", "--base-version 1"));
    let seen = nodes(&read(&h));
    h.db().execute("UPDATE nodes SET updated_at='2999-01-01T00:00:00.000Z'", []).unwrap();
    stale(&h, &node("Two", &format!("--base-version 2 --base-nodes {seen}")));
    stale(&h, &format!("spec revise SPEC-1 --note n --base-version 2 --base-nodes {seen}"));
    assert_eq!(read(&h)["nodes"].as_array().unwrap().len(), 1);
}

#[test]
fn base_nodes_can_come_from_a_file() {
    let h = Hub::init();
    h.ok(NEW);
    add(&h, "Seen");
    let file = h.0.path().join("seen.json");
    std::fs::write(&file, nodes(&read(&h))).unwrap();
    let mut args = h.args("spec approve SPEC-1 --json --base-version 1 --base-nodes");
    args.push(file.to_str().unwrap().into());
    let approved: Value = serde_json::from_str(&run_cli(&args).unwrap_or_else(|e| panic!("{e}"))).unwrap();
    assert_eq!(approved["status"], "approved");
}

#[test]
fn a_base_that_cannot_be_checked_is_refused() {
    let h = Hub::init();
    h.ok(NEW);
    for wrong in [
        "spec revise SPEC-1 --note n --base-version 0",
        "spec revise SPEC-1 --note n --base-version x",
        "spec revise SPEC-1 --note n --base-nodes {}",
        "spec approve SPEC-1 --base-version 1 --base-nodes []",
        "spec approve SPEC-1 --base-version 1 --base-nodes {\"HUB-1\":\"x\"}",
        "spec approve SPEC-1 --base-version 1 --base-nodes {\"NODE-1\":1}",
        "spec show SPEC-1 --base-version 1",
    ] {
        h.err(wrong, "invalid_input");
    }
    assert_eq!(version(&h), 1);
}
