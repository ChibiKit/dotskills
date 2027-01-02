//! `dotskills hub guard-check`: 훅이 부르는 그대로 실제 실행 파일에 JSON 을 넣고 종료 코드와 답을 본다.
use super::hub_cli::Hub;
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

/// 시험하는 쪽의 이름. `ask` 는 따로 적지 않으면 이 담당자로 묻는다.
const ME: &str = "me";

/// 승인된 명세 하나와 내가 맡아 진행 중인 이슈 `HUB-1`(src/**)이 있고, 방금 체크포인트를 남긴 프로젝트.
struct Project {
    hub: Hub,
    home: tempfile::TempDir,
}

struct Said {
    code: i32,
    out: String,
    err: String,
}

impl Said {
    fn json(&self) -> Value {
        serde_json::from_str(&self.out).unwrap_or_else(|e| panic!("{e}: {:?} {:?}", self.out, self.err))
    }

    #[track_caller]
    fn denies(&self, reason: &str) -> Value {
        assert_eq!(self.code, 2, "{} {}", self.out, self.err);
        let json = self.json();
        assert_eq!((&json["decision"], &json["reasonCode"]), (&json!("deny"), &json!(reason)), "{json}");
        assert!(self.err.starts_with(&format!("[hub-workflow-guard/{reason}] ")) && self.err.trim_end().lines().count() == 1, "{}", self.err);
        json
    }

    #[track_caller]
    fn allows(&self) -> Value {
        assert_eq!((self.code, self.err.as_str()), (0, ""), "{}", self.out);
        let json = self.json();
        assert_eq!(json["decision"], "allow");
        json
    }

    #[track_caller]
    fn is_silent(&self) {
        assert_eq!((self.code, self.out.as_str(), self.err.as_str()), (0, "", ""));
    }
}

fn finished(output: Output) -> Said {
    let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
    Said { code: output.status.code().unwrap(), out: text(output.stdout), err: text(output.stderr) }
}

fn guard(home: &Path, args: &[&str], envs: &[(&str, &str)], input: &str) -> Said {
    let mut command = Command::new(env!("CARGO_BIN_EXE_dotskills"));
    command.args(["hub", "guard-check", "--json"]).args(args).env("DOTSKILLS_HOME", home).current_dir(home);
    for name in ["GUARD_OFF", "DOTSKILLS_HUB_ISSUE", "DOTSKILLS_HUB_PORT", "LC_ALL", "LC_MESSAGES", "LANG"] {
        command.env_remove(name);
    }
    command.envs(envs.iter().copied()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().unwrap();
    // `GUARD_OFF` 는 입력을 읽지 않고 끝나므로 관이 먼저 닫힐 수 있다.
    let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
    finished(child.wait_with_output().unwrap())
}

impl Project {
    fn new() -> Self {
        let it = Self { hub: Hub::init(), home: tempfile::tempdir().unwrap() };
        it.git(&["init", "-q", "-b", "main"]);
        it.write("src/a.rs", "1");
        it.commit_all();
        it.hub.ok("spec create --title S1 --north-star N");
        it.hub.ok("spec approve SPEC-1");
        it.hub.ok(&format!("issue create --title T1 --goal G --spec SPEC-1 --owns src/** --assignee {ME}"));
        it.hub.ok("issue move HUB-1 --to InProgress");
        it.checkpoint();
        it
    }

    fn root(&self) -> &Path {
        self.hub.0.path()
    }

    fn path(&self, name: &str) -> String {
        self.root().join(name).to_str().unwrap().to_owned()
    }

    fn write(&self, name: &str, text: &str) {
        let path = self.root().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn git(&self, args: &[&str]) -> String {
        let git = Command::new("git").arg("-C").arg(self.root()).args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(git.status.success(), "{args:?} {}", String::from_utf8_lossy(&git.stderr));
        String::from_utf8(git.stdout).unwrap().trim().to_owned()
    }

    fn commit_all(&self) {
        self.git(&["add", "--", "src"]);
        self.git(&["commit", "-qm", "c"]);
    }

    fn checkpoint(&self) {
        let event = self.hub.ok("checkpoint --issue HUB-1 --auto");
        assert_eq!(event["payload"]["syncV1"]["worktree"].as_str().map(str::len), Some(64), "{event}");
    }

    fn ask(&self, envs: &[(&str, &str)], mut request: Value) -> Said {
        for (key, value) in [("projectRoot", json!(self.root())), ("cwd", json!(self.root())), ("agent", json!(ME))] {
            if request.get(key).is_none() {
                request[key] = value;
            }
        }
        guard(self.home.path(), &[], envs, &request.to_string())
    }

    fn tool(&self, name: &str, input: Value) -> Said {
        self.ask(&[], json!({ "event": "PreToolUse", "toolName": name, "toolInput": input }))
    }

    fn edit(&self, name: &str) -> Said {
        self.tool("Edit", json!({ "file_path": self.path(name) }))
    }

    fn bash(&self, command: &str) -> Said {
        self.tool("Bash", json!({ "command": command }))
    }

    fn delegate(&self, brief: &str) -> Said {
        self.tool("Task", json!({ "prompt": brief }))
    }

    fn stop(&self, active: Option<bool>, work: Value) -> Said {
        let mut request = json!({ "event": "Stop", "work": work });
        if let Some(active) = active {
            request["stopHookActive"] = json!(active);
        }
        self.ask(&[], request)
    }

    fn complete(&self) -> Said {
        self.ask(&[], json!({ "event": "Complete", "issueId": "HUB-1" }))
    }

    /// 완료로 옮길 수 있는 곳까지. 상태가 바뀌므로 앞의 체크포인트는 낡는다.
    fn passes_review(&self) {
        self.hub.ok("issue move HUB-1 --to R1Review");
        // 허브는 이 저장소에 있는 커밋만 증거로 받는다.
        let head = self.git(&["rev-parse", "HEAD"]);
        self.hub.ok(&format!("stamp --issue HUB-1 --stage R2Pass --sha {head} --test-cmd t --test-summary s --reviewer other --author me"));
        self.hub.ok("issue move HUB-1 --to R2Pass");
    }

    fn edited(&self) -> Value {
        json!([{ "toolName": "Edit", "toolInput": { "file_path": self.path("src/a.rs") } }])
    }

    fn settings(&self, guard: Value) {
        fs::write(self.home.path().join("py-allow.json"), json!({ "hubWorkflowGuard": guard }).to_string()).unwrap();
    }

    fn brief_hash(&self) -> String {
        self.hub.ok("brief HUB-1")["brief_hash"].as_str().unwrap().to_owned()
    }
}

#[test]
fn a_project_without_a_hub_is_never_touched() {
    let dir = tempfile::tempdir().unwrap();
    let request = |tool: &str, input: Value| json!({ "event": "PreToolUse", "projectRoot": dir.path(), "cwd": dir.path(), "toolName": tool, "toolInput": input });
    for (tool, input) in [
        ("Edit", json!({ "file_path": dir.path().join("a.rs") })),
        ("Bash", json!({ "command": "node -e x && git commit -m x; rm -rf a{b" })),
        ("Task", json!({ "prompt": "do it" })),
    ] {
        guard(dir.path(), &[], &[], &request(tool, input).to_string()).is_silent();
    }
    guard(dir.path(), &[], &[], "{not json").is_silent();
    guard(dir.path(), &[], &[], &json!({ "event": "Complete", "projectRoot": dir.path() }).to_string()).is_silent();
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0, "아무것도 만들지 않는다");
}

#[test]
fn exploring_is_free_and_switches_turn_only_this_hook_off() {
    let it = Project::new();
    it.git(&["checkout", "-q", "-b", "HUB-99"]);
    for (tool, input) in [("Read", json!({ "file_path": "src/a.rs" })), ("Glob", json!({ "pattern": "*" })), ("Grep", json!({ "pattern": "x" }))] {
        it.tool(tool, input).is_silent();
    }
    for free in ["git status", "git diff HEAD | head -5", "git log --oneline 2>/dev/null", "dotskills hub issue move HUB-1 --to InProgress", "cargo test > /dev/null"] {
        it.bash(free).is_silent();
    }
    for gated in ["git diff --output=src/p", "dotskills hub issue list > src/x", "dotskills hub issue list && rm src/a.rs", "node -e 1"] {
        assert_eq!(it.bash(gated).code, 2, "{gated}");
    }
    let edit = json!({ "event": "PreToolUse", "toolName": "Edit", "toolInput": { "file_path": it.path("src/a.rs") } });
    it.ask(&[("GUARD_OFF", "1")], edit.clone()).is_silent();
    it.bash("GUARD_OFF=1 rm src/a.rs").denies("ISSUE");
    it.settings(json!({ "enabled": false }));
    it.ask(&[], edit.clone()).is_silent();
    guard(it.home.path(), &["--root", it.root().to_str().unwrap()], &[], "{").is_silent();
    it.settings(json!({ "enabled": "no" }));
    it.ask(&[], edit).denies("ISSUE");
}

#[test]
fn a_dispatch_must_name_one_open_issue() {
    let it = Project::new();
    let passed = it.delegate("HUB-1 구현\n설명").allows();
    assert_eq!((&passed["issueId"], &passed["specId"]), (&json!("HUB-1"), &json!("SPEC-1")));
    for missing in ["구현해 줘", "task_42 진행", "예시: HUB-1", "> HUB-1"] {
        assert_eq!(it.delegate(missing).denies("ISSUE")["vars"]["detail"], "NO_ISSUE", "{missing}");
    }
    assert_eq!(it.delegate("HUB-9 구현").denies("ISSUE")["vars"]["detail"], "UNKNOWN_ID");
    it.hub.ok("issue create --title T2 --goal G --spec SPEC-1 --owns docs/**");
    it.delegate("HUB-1 과 HUB-2").denies("AMBIGUOUS");
    let todo = it.delegate("HUB-2 구현").denies("ISSUE");
    assert_eq!(todo["vars"]["command"], "dotskills hub issue move HUB-2 --to InProgress");

    // 환경변수와 브랜치는 위임의 증거가 아니다.
    let request = json!({ "event": "PreToolUse", "toolName": "Agent", "toolInput": { "prompt": "구현" } });
    it.ask(&[("DOTSKILLS_HUB_ISSUE", "HUB-1")], request).denies("ISSUE");
    it.bash("orca orchestration worker-start --spec \"HUB-1 구현\"").allows();
    it.bash("orca orchestration worker-start --spec \"구현\"").denies("ISSUE");

    let hash = it.hub.ok("brief HUB-2")["brief_hash"].as_str().unwrap().to_owned();
    it.hub.ok("issue move HUB-2 --to InProgress");
    it.hub.err(&format!("issue set-owns HUB-2 --owns docs/b/** --brief-hash {hash}"), "STALE_BRIEF");
}

#[test]
fn an_edit_finds_its_issue_in_a_fixed_order() {
    let it = Project::new();
    assert_eq!(it.edit("src/a.rs").allows()["issueId"], "HUB-1");
    it.edit("docs/x.md").denies("ISSUE");
    it.hub.ok(&format!("issue create --title T2 --goal G --spec SPEC-1 --owns src/a.rs --assignee {ME}"));
    it.hub.ok("issue move HUB-2 --to InProgress");
    it.edit("src/a.rs").denies("AMBIGUOUS");

    let edit = json!({ "event": "PreToolUse", "toolName": "Write", "toolInput": { "file_path": it.path("src/b.rs") } });
    let with = |extra: Value| {
        let mut request = edit.clone();
        request.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        request
    };
    // 명시한 ID 가 틀리면 아래 후보로 내려가지 않는다.
    it.ask(&[("DOTSKILLS_HUB_ISSUE", "HUB-x")], edit.clone()).denies("ISSUE");
    it.ask(&[("DOTSKILLS_HUB_ISSUE", "HUB-2")], with(json!({ "issueId": "HUB-1" }))).denies("AMBIGUOUS");
    it.git(&["checkout", "-q", "-b", "feat/HUB-1-and-HUB-2"]);
    it.ask(&[], edit.clone()).denies("AMBIGUOUS");
    it.git(&["checkout", "-q", "-b", "feat/hub-77"]);
    assert_eq!(it.ask(&[], edit.clone()).denies("ISSUE")["issueId"], "HUB-77");
    it.hub.ok("claim --issue HUB-1 --agent session-1 --owns lib/**");
    let bound = it.ask(&[], with(json!({ "sessionId": "session-1" }))).denies("FRESHNESS");
    assert_eq!((&bound["issueId"], &bound["vars"]["detail"]), (&json!("HUB-1"), &json!("BRIEF_CHANGED")));
}

/// 담당자와 경로가 모두 맞는다는 근거가 없으면 고르지 않고 어느 이슈인지 묻는다.
#[test]
fn an_issue_is_guessed_only_for_its_own_assignee_and_scope() {
    let it = Project::new();
    let edit = |agent: Value, name: &str| it.ask(&[], json!({ "event": "PreToolUse", "agent": agent, "toolName": "Edit", "toolInput": { "file_path": it.path(name) } }));
    assert_eq!(edit(json!(null), "src/a.rs").denies("ISSUE")["vars"]["detail"], "NO_ISSUE");
    it.hub.ok("issue create --title T2 --goal G --spec SPEC-1 --owns docs/**");
    it.hub.ok("issue create --title T3 --goal G --spec SPEC-1 --assignee carol");
    for id in ["HUB-2", "HUB-3"] {
        it.hub.ok(&format!("issue move {id} --to InProgress"));
        it.hub.ok(&format!("checkpoint --issue {id} --auto"));
    }
    it.checkpoint();
    assert_eq!(edit(json!(ME), "src/a.rs").allows()["issueId"], "HUB-1");
    for (agent, name) in [(json!(null), "src/a.rs"), (json!(" "), "src/a.rs"), (json!("bob"), "src/a.rs"), (json!(null), "docs/x.md"), (json!("bob"), "docs/x.md"), (json!("carol"), "lib/x.rs")] {
        assert_eq!(edit(agent.clone(), name).denies("ISSUE")["vars"]["detail"], "NO_ISSUE", "{agent} {name}");
    }
    // 완료도 남의 이슈로 보지 않는다. 명시하면 본다.
    for agent in [json!(null), json!("bob")] {
        let stop = json!({ "event": "Stop", "agent": agent, "stopHookActive": false, "work": it.edited() });
        assert_eq!(it.ask(&[], stop.clone()).denies("ISSUE")["vars"]["detail"], "NO_ISSUE", "{agent}");
        assert_eq!(it.ask(&[("DOTSKILLS_HUB_ISSUE", "HUB-1")], stop).allows()["issueId"], "HUB-1");
    }
}

#[test]
fn the_role_decides_which_states_may_work() {
    let it = Project::new();
    it.hub.ok("issue move HUB-1 --to R1Review");
    it.checkpoint();
    let edit = |role: &str| json!({ "event": "PreToolUse", "issueId": "HUB-1", "role": role, "toolName": "Edit", "toolInput": { "file_path": it.path("src/a.rs") } });
    assert_eq!(it.ask(&[], edit("implement")).denies("ISSUE")["vars"]["status"], "R1Review");
    it.ask(&[], edit("review")).allows();
    it.delegate("HUB-1 role=qa 확인").allows();
    it.delegate("HUB-1 구현").denies("ISSUE");
    guard(it.home.path(), &["--root", it.root().to_str().unwrap()], &[], &edit("boss").to_string()).denies("MALFORMED");
}

#[test]
fn only_an_approved_spec_lets_work_start() {
    let it = Project::new();
    it.hub.ok(&format!("issue create --title T2 --goal G --owns docs/** --assignee {ME}"));
    it.hub.ok("issue move HUB-2 --to InProgress");
    let unlinked = it.edit("docs/a.md").denies("SPEC");
    assert_eq!(unlinked["vars"]["command"], "dotskills hub issue link-spec HUB-2 --spec <SPEC-ID> --brief-hash <HASH>");
    let hash = unlinked["vars"]["briefHash"].as_str().unwrap();

    it.hub.err("issue link-spec HUB-2 --spec SPEC-1", "missing_argument");
    it.hub.ok(&format!("issue link-spec HUB-2 --spec SPEC-1 --brief-hash {hash}"));
    it.edit("docs/a.md").denies("FRESHNESS");

    it.hub.db().execute("UPDATE specs SET status='draft'", []).unwrap();
    let draft = it.edit("src/a.rs").denies("SPEC");
    assert_eq!((&draft["gate"], &draft["vars"]["command"]), (&json!("spec"), &json!("dotskills hub spec approve SPEC-1")));
    it.hub.db().execute("UPDATE specs SET status='archived'", []).unwrap();
    assert_eq!(it.edit("src/a.rs").denies("SPEC")["vars"]["detail"], "ARCHIVED");
    for broken in ["SPEC-77", "spec one"] {
        it.hub.db().execute_batch(&format!("PRAGMA foreign_keys=OFF; UPDATE issues SET spec_id='{broken}' WHERE id='HUB-1'")).unwrap();
        assert_eq!(it.edit("src/a.rs").denies("SPEC")["vars"]["detail"], "BROKEN_LINK", "{broken}");
    }
}

#[test]
fn every_change_needs_a_new_checkpoint() {
    let it = Project::new();
    let detail = |said: Said| said.denies("FRESHNESS")["vars"]["detail"].as_str().unwrap().to_owned();
    it.edit("src/a.rs").allows();
    it.write("src/a.rs", "2");
    assert_eq!(detail(it.edit("src/a.rs")), "TREE_CHANGED");
    it.checkpoint();
    it.edit("src/a.rs").allows();
    it.write("src/a.rs", "3");
    assert_eq!(detail(it.edit("src/a.rs")), "TREE_CHANGED", "이름과 상태가 같아도 내용이 다르다");
    it.checkpoint();
    it.git(&["add", "--", "src/a.rs"]);
    assert_eq!(detail(it.bash("git commit -m x")), "TREE_CHANGED", "인덱스만 바뀌었다");
    it.checkpoint();
    it.bash("git commit -m x").allows();
    assert_eq!(it.bash("git add src/a.rs && git commit -m x").denies("UNKNOWN_SCOPE")["vars"]["detail"], "COMPOUND_COMMIT");
    it.git(&["commit", "-qm", "x"]);
    assert_eq!(detail(it.edit("src/a.rs")), "HEAD_MOVED");
    it.checkpoint();
    it.write("src/new.rs", "");
    assert_eq!(detail(it.edit("src/a.rs")), "TREE_CHANGED", "추적하지 않는 파일");
    it.checkpoint();
    fs::remove_file(it.root().join("src/new.rs")).unwrap();
    assert_eq!(detail(it.edit("src/a.rs")), "TREE_CHANGED", "지운 파일");
    it.checkpoint();

    // 손으로 남긴 메모는 증거가 아니지만 앞의 자동 기록을 가리지도 않는다.
    it.hub.ok("checkpoint --issue HUB-1 --note memo");
    it.edit("src/a.rs").allows();
    it.hub.ok("spec revise SPEC-1 --north-star N2 --note why");
    it.hub.ok("spec approve SPEC-1");
    assert_eq!(detail(it.edit("src/a.rs")), "SPEC_CHANGED");
    it.checkpoint();
    it.hub.ok("issue add-constraint HUB-1 --title C --body B");
    assert_eq!(detail(it.edit("src/a.rs")), "BRIEF_CHANGED");
    it.checkpoint();
    it.edit("src/a.rs").allows();
}

#[test]
fn a_checkpoint_counts_only_in_its_own_worktree() {
    let it = Project::new();
    let other = tempfile::tempdir().unwrap();
    let tree = other.path().join("tree");
    it.git(&["worktree", "add", "-q", "-b", "side", tree.to_str().unwrap()]);
    let db = it.path(".dotskills/hub.sqlite");
    let request = json!({ "event": "PreToolUse", "projectRoot": tree, "cwd": tree, "agent": ME, "toolName": "Edit", "toolInput": { "file_path": tree.join("src/a.rs") } });
    let said = guard(it.home.path(), &["--db", &db], &[], &request.to_string());
    assert_eq!(said.denies("FRESHNESS")["vars"]["detail"], "NO_CHECKPOINT");
    let payload: String = it.hub.db().query_row("SELECT payload_json FROM events WHERE kind='checkpoint'", [], |r| r.get(0)).unwrap();
    let sync = &serde_json::from_str::<Value>(&payload).unwrap()["syncV1"];
    let mut keys: Vec<_> = sync.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["baseVersion", "dirtyDigest", "headOid", "indexDigest", "specDigest", "specId", "worktree"]);
    assert!(!sync.to_string().contains("src"), "경로를 남기지 않는다: {sync}");
}

#[test]
fn stop_blocks_once_and_then_only_warns() {
    let it = Project::new();
    it.stop(Some(false), it.edited()).allows();
    it.write("src/a.rs", "2");
    it.stop(Some(false), json!([])).is_silent();
    it.stop(Some(false), json!([{ "toolName": "Read", "toolInput": {} }])).is_silent();
    it.ask(&[], json!({ "event": "Stop", "stopHookActive": false })).is_silent();
    it.stop(Some(false), it.edited()).denies("FRESHNESS");
    for active in [Some(true), None] {
        let again = it.stop(active, it.edited());
        assert_eq!((again.code, &again.json()["decision"]), (0, &json!("warn")));
        assert!(again.err.starts_with("[hub-workflow-guard/STOP_LIMIT] "), "{}", again.err);
    }
    it.ask(&[], json!({ "event": "Complete", "stopHookActive": true })).denies("FRESHNESS");
    it.checkpoint();
    it.stop(Some(false), it.edited()).allows();

    // 끝낸 이슈는 끝내기 전에 검사한 그 작업일 때만 지나간다.
    it.hub.ok("claim --issue HUB-1 --agent me --owns lib/**");
    it.passes_review();
    it.checkpoint();
    it.complete().allows();
    it.hub.ok("issue move HUB-1 --to Done");
    it.complete().allows();
    it.stop(Some(false), it.edited()).allows();
    it.write("src/a.rs", "3");
    assert_eq!(it.stop(Some(false), it.edited()).denies("FRESHNESS")["issueId"], "HUB-1");
}

/// 완료 검사가 거절한 일은 상태만 `Done` 으로 옮겨도 여전히 거절한다.
#[test]
fn moving_to_done_is_not_a_passed_check() {
    let it = Project::new();
    let detail = |said: Said| said.denies("FRESHNESS")["vars"]["detail"].as_str().unwrap().to_owned();
    it.hub.ok(&format!("issue set-owns HUB-1 --owns other.txt --brief-hash {}", it.brief_hash()));
    it.passes_review();
    assert_eq!(detail(it.complete()), "BRIEF_CHANGED");
    it.hub.ok("issue move HUB-1 --to Done");
    assert_eq!(detail(it.complete()), "BRIEF_CHANGED");
    assert_eq!(detail(it.stop(Some(false), it.edited())), "BRIEF_CHANGED");
    it.checkpoint();
    it.complete().allows();
    it.stop(Some(false), it.edited()).allows();
    // 완료 직전의 지시만 적어 두면 되는 까닭: 끝낸 이슈의 지시는 고칠 수 없다.
    it.hub.err("issue add-constraint HUB-1 --title C --body B", "invalid_input");
}

#[test]
fn an_open_conflict_stops_the_whole_project() {
    let it = Project::new();
    it.hub.db().execute("INSERT INTO spec_conflicts(id,source_spec_id,kind,summary,created_at) VALUES('CONF-1','SPEC-1','similar','s','t')", []).unwrap();
    let open = it.edit("src/a.rs").denies("CONFLICT");
    assert_eq!(open["vars"]["command"], "dotskills hub spec conflicts --status open");
    // 합의하기 전에는 한쪽을 고르는 명령을 어디에도 적지 않는다.
    assert!(!open.to_string().contains("resolve-conflict"), "{open}");
    let line = open["vars"]["message"].as_str().unwrap();
    assert_eq!(line.split(" | ").nth(1), Some("dotskills hub spec conflicts --status open"), "{line}");
    assert!(open["vars"]["url"].as_str().unwrap().ends_with("/#/specs/SPEC-1"));
    it.settings(json!({ "gates": { "conflict": false } }));
    it.edit("src/a.rs").allows();
    it.settings(json!({}));
    it.hub.ok("spec resolve-conflict CONF-1 --action keep-existing --note agreed");
    it.edit("src/a.rs").allows();
}

#[test]
fn another_issue_keeps_what_it_owns() {
    let it = Project::new();
    it.hub.ok("issue create --title T2 --goal G --spec SPEC-1 --owns src/b/**");
    let edit = json!({ "event": "PreToolUse", "issueId": "HUB-1", "toolName": "Edit", "toolInput": { "file_path": it.path("src/a.rs") } });
    it.ask(&[], edit.clone()).allows();
    it.hub.ok("issue move HUB-2 --to InProgress");
    let declared = it.ask(&[], edit.clone()).denies("OWNERSHIP");
    assert_eq!((&declared["vars"]["otherIssue"], &declared["vars"]["path"]), (&json!("HUB-2"), &json!("src/b/**")));
    assert_eq!(declared["vars"]["command"], "dotskills hub issue set-owns HUB-1 --owns \"<scope>\" --brief-hash <HASH>");
    it.hub.ok(&format!("issue set-owns HUB-1 --owns src/a.rs --brief-hash {}", it.brief_hash()));
    it.checkpoint();
    it.ask(&[], edit.clone()).allows();

    // 선언은 겹치지 않아도 실제로 쓰는 경로는 겹칠 수 있다.
    let mut theirs = edit.clone();
    theirs["toolInput"]["file_path"] = json!(it.path("src/b/c.rs"));
    it.ask(&[], theirs).denies("OWNERSHIP");
    let patch = format!("*** Begin Patch\n*** Update File: {}\n*** Move to: src/b/z.rs\n*** End Patch", it.path("src/a.rs"));
    it.ask(&[("DOTSKILLS_HUB_ISSUE", "HUB-1")], json!({ "event": "PreToolUse", "toolName": "apply_patch", "toolInput": { "input": patch } })).denies("OWNERSHIP");

    it.hub.ok("issue move HUB-2 --to Todo");
    it.hub.ok("claim --issue HUB-2 --agent bob --reads src/**");
    it.ask(&[], edit.clone()).allows();
    it.hub.ok("claim --issue HUB-2 --agent bob --owns src/b.rs");
    it.ask(&[], edit.clone()).allows();
    it.hub.db().execute("UPDATE claims SET pattern='src/a.rs' WHERE mode='own'", []).unwrap();
    let held = it.ask(&[], edit.clone()).denies("OWNERSHIP");
    assert_eq!(held["vars"]["command"], "dotskills hub claim --issue HUB-2 --agent \"<owner>\" --release");
    assert!(!held.to_string().contains("bob"), "{held}");
    it.hub.ok("claim --issue HUB-2 --agent bob --release");
    it.ask(&[], edit).allows();
}

#[test]
fn an_unclear_or_ownerless_scope_is_refused() {
    let it = Project::new();
    for unclear in ["node -e \"require('fs')\"", "rm $FILES", "cat x | xargs rm", "echo 'x"] {
        it.bash(unclear).denies("UNKNOWN_SCOPE");
    }
    it.hub.ok("issue create --title T2 --goal G --spec SPEC-1");
    it.hub.ok("issue move HUB-2 --to InProgress");
    it.hub.ok("checkpoint --issue HUB-2 --auto");
    assert_eq!(it.delegate("HUB-2 구현").denies("UNKNOWN_SCOPE")["vars"]["detail"], "NO_OWNS");

    let other = Project::new();
    let both = format!("rm src/a.rs {}", other.path("src/a.rs").replace('\\', "/"));
    assert_eq!(it.bash(&both).denies("UNKNOWN_SCOPE")["vars"]["detail"], "MANY_ROOTS");
    let theirs = it.tool("Edit", json!({ "file_path": other.path("src/a.rs") }));
    assert_eq!(theirs.allows()["issueId"], "HUB-1", "다른 프로젝트의 파일은 그 프로젝트의 허브로 본다");
    other.write("src/a.rs", "9");
    it.tool("Edit", json!({ "file_path": other.path("src/a.rs") })).denies("FRESHNESS");
}

/// 게이트 열여섯 조합마다, 꺼진 게이트의 사유만 빠지고 나머지 가운데 첫 사유가 나온다.
#[test]
fn a_switched_off_gate_hides_only_its_own_reason() {
    let it = Project::new();
    it.hub.ok("issue move HUB-1 --to R1Review");
    it.write("src/a.rs", "2");
    it.hub.db().execute_batch("UPDATE specs SET status='draft'; INSERT INTO spec_conflicts(id,source_spec_id,kind,summary,created_at) VALUES('CONF-1','SPEC-1','similar','s','t')").unwrap();
    let edit = json!({ "event": "PreToolUse", "issueId": "HUB-1", "toolName": "Edit", "toolInput": { "file_path": it.path("src/a.rs") } });
    for bits in 0..16 {
        let on = [bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0];
        it.settings(json!({ "gates": { "issue": on[0], "spec": on[1], "freshness": on[2], "conflict": on[3] } }));
        let said = it.ask(&[], edit.clone());
        match ["ISSUE", "SPEC", "FRESHNESS", "CONFLICT"].into_iter().zip(on).find(|(_, on)| *on) {
            Some((first, _)) => drop(said.denies(first)),
            None => drop(said.allows()),
        }
    }
}

#[test]
fn with_the_issue_gate_off_conflicts_and_paths_are_still_checked() {
    let it = Project::new();
    it.settings(json!({ "gates": { "issue": false } }));
    it.edit("docs/free.md").allows();
    it.hub.ok("issue create --title T2 --goal G --owns docs/**");
    it.hub.ok("issue move HUB-2 --to InProgress");
    it.hub.ok("issue create --title T3 --goal G --owns docs/x.md");
    it.hub.ok("issue move HUB-3 --to InProgress");
    it.edit("docs/x.md").denies("OWNERSHIP");
    it.settings(json!({ "gates": { "spec": false } }));
    let edit = json!({ "event": "PreToolUse", "issueId": "HUB-2", "toolName": "Edit", "toolInput": { "file_path": it.path("docs/free.md") } });
    it.ask(&[], edit).denies("FRESHNESS");
}

#[test]
fn bad_input_is_refused_only_where_there_is_a_hub() {
    let it = Project::new();
    let root = it.root().to_str().unwrap();
    for bad in ["", "[]", "{", r#"{"event":"Nope"}"#, r#"{"event":"PreToolUse","tool":"Edit"}"#, r#"{"event":"PreToolUse"}"#] {
        guard(it.home.path(), &["--root", root], &[], bad).denies("MALFORMED");
    }
    let usage = guard(it.home.path(), &["--wat"], &[], "{}");
    assert_eq!((usage.code, usage.out.as_str()), (2, ""));
}

/// 데이터베이스의 글자 하나도 바꾸지 않고, 아직 옮겨 적지 않은 WAL 의 커밋까지 본다.
#[test]
fn reading_never_writes_and_sees_the_wal() {
    let it = Project::new();
    let db = it.root().join(".dotskills/hub.sqlite");
    let writer = it.hub.db();
    writer.execute_batch("PRAGMA wal_autocheckpoint=0; UPDATE specs SET status='draft'").unwrap();
    let state = || {
        let mut files: Vec<PathBuf> = fs::read_dir(db.parent().unwrap()).unwrap().map(|entry| entry.unwrap().path()).collect();
        files.sort();
        let wal = fs::read(db.with_file_name("hub.sqlite-wal")).unwrap();
        (files, fs::read(&db).unwrap(), wal, writer.query_row("SELECT max(seq) FROM events", [], |r| r.get::<_, i64>(0)).unwrap())
    };
    let before = state();
    assert!(!before.2.is_empty());
    it.edit("src/a.rs").denies("SPEC");
    writer.execute_batch("UPDATE specs SET status='approved'").unwrap();
    let before = state();
    it.edit("src/a.rs").allows();
    assert!(before == state(), "본 파일·WAL·기록이 그대로다");

    // 다른 프로세스가 쓰는 중이어도 기다리지 않고 마지막 커밋을 읽는다.
    writer.execute_batch("BEGIN IMMEDIATE; UPDATE specs SET status='draft'").unwrap();
    it.edit("src/a.rs").allows();
    writer.execute_batch("ROLLBACK").unwrap();
}

#[test]
fn a_locked_or_strange_database_says_so() {
    let it = Project::new();
    let db = it.root().join(".dotskills/hub.sqlite");
    {
        let owner = it.hub.db();
        owner.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE specs SET title='x'; COMMIT").unwrap();
        // WAL 에서는 배타 연결이 있어도 읽힐 수 있다. 막혔으면 시간 초과라고 밝혀야 한다.
        let said = it.edit("src/a.rs");
        assert!(said.code == 0 || ["TIMEOUT", "FRESHNESS"].contains(&said.json()["reasonCode"].as_str().unwrap()), "{}", said.out);
    }
    it.hub.db().execute("UPDATE hub_meta SET value='99' WHERE key='schema_version'", []).unwrap();
    it.edit("src/a.rs").denies("UNREADABLE");
    for end in ["-wal", "-shm"] {
        let _ = fs::remove_file(db.with_file_name(format!("hub.sqlite{end}")));
    }
    fs::write(&db, "not a database").unwrap();
    it.edit("src/a.rs").denies("UNREADABLE");
}

#[test]
fn the_line_follows_the_language_and_the_port() {
    let it = Project::new();
    it.write("src/a.rs", "2");
    let edit = json!({ "event": "PreToolUse", "toolName": "Edit", "toolInput": { "file_path": it.path("src/a.rs") } });
    let guess = it.ask(&[("LANG", "ko_KR.UTF-8"), ("DOTSKILLS_HUB_PORT", "4555")], edit.clone());
    assert!(guess.err.contains("체크포인트") && guess.err.contains(" | dotskills hub checkpoint --issue HUB-1 --auto | http://127.0.0.1:4555/#/specs/SPEC-1"), "{}", guess.err);
    assert_eq!(guess.json()["vars"]["serveCommand"], "dotskills hub serve --open");
    let mut told = edit;
    told["locale"] = json!("zh-Hant");
    told["port"] = json!(4999);
    let told = it.ask(&[("LANG", "ko_KR.UTF-8")], told);
    assert!(told.err.contains("檢查點") && told.err.contains(":4999/#/"), "{}", told.err);
    assert_eq!(told.json()["vars"]["portSource"], "session");
}

#[test]
fn repairs_need_the_brief_that_was_read() {
    let it = Project::new();
    it.hub.err("issue set-owns HUB-1 --owns src/a.rs", "missing_argument");
    it.hub.err("issue set-owns HUB-1 --owns src/a.rs --brief-hash abc", "invalid_input");
    it.hub.err(&format!("issue set-owns HUB-1 --owns src/a.rs --brief-hash {}", "0".repeat(64)), "STALE_BRIEF");
    it.hub.err(&format!("issue set-owns HUB-1 --owns , --brief-hash {}", it.brief_hash()), "invalid_input");
    let fixed = it.hub.ok(&format!("issue set-owns HUB-1 --owns src/a.rs,lib/** --brief-hash {}", it.brief_hash()));
    assert_eq!(fixed["owns"], json!(["src/a.rs", "lib/**"]));
    it.hub.err("--auto guard-check", "invalid_arguments");
}

#[test]
fn the_session_port_is_not_used_for_another_project() {
    let (here, other) = (Project::new(), Project::new());
    other.hub.ok("issue move HUB-1 --to Canceled");
    let request = json!({ "event": "PreToolUse", "port": 4999, "toolName": "Edit", "toolInput": { "file_path": other.path("src/a.rs") } });
    let said = here.ask(&[("DOTSKILLS_HUB_PORT", "4555")], request).denies("ISSUE");
    assert!(said["vars"]["url"].as_str().unwrap().starts_with("http://127.0.0.1:4555/"), "{said}");
    assert_eq!(said["vars"]["portSource"], "settings");
}
