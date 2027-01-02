//! 허브 명령줄: 저장소의 규칙이 명령에서도 그대로 지켜지는지 본다.
use dotskills::hub::cli::{self, Output};
use dotskills::hub::intel::SimilarSpec;
use dotskills::hub::server::{self, Port, ServerConfig};
use rusqlite::Connection;
use serde_json::{json, Value};
pub(super) fn run_cli(args: &[String]) -> Output {
    cli::run_cli_with_serve(args, |_| unreachable!("serve"))
}
pub(super) struct Hub(pub(super) tempfile::TempDir);
impl Hub {
    pub(super) fn init() -> Self {
        let h = Self(tempfile::tempdir().unwrap());
        h.ok("init");
        h
    }
    pub(super) fn args(&self, s: &str) -> Vec<String> {
        let mut a = vec!["--root".into(), self.0.path().to_str().unwrap().into()];
        a.extend(s.split_whitespace().map(str::to_owned));
        a
    }
    pub(super) fn ok(&self, s: &str) -> Value {
        let v =
            run_cli(&self.args(&format!("{s} --json"))).unwrap_or_else(|e| panic!("{s}: {e}"));
        serde_json::from_str(&v).unwrap()
    }
    pub(super) fn err(&self, s: &str, code: &str) -> Value {
        let v: Value =
            serde_json::from_str(&run_cli(&self.args(&format!("{s} --json"))).unwrap_err())
                .unwrap();
        assert_eq!(v["code"], code, "{s}: {v}");
        v
    }
    pub(super) fn db(&self) -> Connection {
        Connection::open(self.0.path().join(".dotskills/hub.sqlite")).unwrap()
    }
}
#[test]
fn proof_and_budget() {
    let h = Hub::init();
    h.ok("spec create --title Engine --north-star Quality");
    h.ok("spec add-node SPEC-1 --kind Invariant --title Safety --body Forever");
    h.ok("spec approve SPEC-1");
    h.ok("issue create --spec SPEC-1 --title Work --goal Ship --owns src/* --verify-cmd check --assignee agent");
    h.err("issue move HUB-1 --to Done", "invalid_transition");
    h.ok("issue move HUB-1 --to InProgress");
    h.ok("issue move HUB-1 --to R1Review");
    h.err("issue move HUB-1 --to R2Pass", "proof_required");
    let old = h.ok("brief --agent agent");
    assert_eq!(old, h.ok("brief HUB-1"));
    h.ok("issue add-constraint HUB-1 --title Stop --body Freeze");
    h.ok(&format!(
        "event --issue HUB-1 --agent agent --kind note --summary {}",
        "x".repeat(6000)
    ));
    let b = h.ok("brief HUB-1 --budget-tokens 300");
    assert!(b["estimated_tokens"].as_u64().unwrap() <= 300);
    assert_eq!(b["truncated"], true);
    for word in ["Forever", "Freeze", "src/*", "check", "HUB-OVER-SUMMARY"] {
        assert!(b.to_string().contains(word), "{b}")
    }
    let compact =
        run_cli(&h.args("brief HUB-1 --format compact --budget-tokens 300")).unwrap();
    assert!(compact.starts_with("[HUB-OVER-SUMMARY]"));
    let hash = b["brief_hash"].as_str().unwrap();
    assert!(compact.contains(hash));
    assert_ne!(old["brief_hash"], hash);
    let stamp="stamp --issue HUB-1 --stage R2Pass --sha abc1234 --test-cmd check --test-summary pass --reviewer other --author agent --brief-hash";
    assert_eq!(
        h.err(
            &format!("{stamp} {}", old["brief_hash"].as_str().unwrap()),
            "STALE_BRIEF"
        )["brief_hash"],
        hash
    );
    h.err("issue move HUB-1 --to R2Pass", "proof_required");
    h.ok(&format!("{stamp} {hash}"));
    h.ok("issue move HUB-1 --to R2Pass");
    let done = "issue move HUB-1 --to Done --brief-hash";
    let now = h.err(&format!("{done} {hash}"), "STALE_BRIEF");
    h.ok(&format!("{done} {}", now["brief_hash"].as_str().unwrap()));
    h.err("issue move HUB-1 --to Todo", "invalid_transition");
}

#[test]
fn claims_dag_and_authority() {
    let h = Hub::init();
    h.err(
        "issue create --title A --goal B --needs HUB-1",
        "cycle_detected",
    );
    h.ok("issue create --title A --goal B");
    h.db()
        .execute("UPDATE issues SET needs_json='[\"HUB-2\"]'", [])
        .unwrap();
    h.err(
        "issue create --title C --goal D --needs HUB-1",
        "cycle_detected",
    );
    h.db()
        .execute("UPDATE issues SET needs_json='[]'", [])
        .unwrap();
    h.ok("issue create --title C --goal D --needs HUB-1");
    assert_eq!(h.ok("issue list")[1]["needs"], json!(["HUB-1"]));
    assert_eq!(h.ok("issue show HUB-2")["goal"], "D");
    let old = h.ok("brief HUB-1");
    h.ok(r"claim --agent dev --issue HUB-1 --owns .\src\*.rs --reads docs");
    let b = h.ok("brief --agent dev");
    assert_ne!(b["brief_hash"], old["brief_hash"]);
    assert_eq!(b["active_owns"][0]["pattern"], "src/*.rs");
    h.err(
        "claim --agent alt --issue HUB-2 --owns src/../x",
        "invalid_path",
    );
    let conflict = h.err(
        "claim --agent alt --issue HUB-2 --owns lib,src/a*",
        "claim_conflict",
    );
    assert_eq!(conflict["conflict"]["conflicting_issue_id"], "HUB-1");
    assert_eq!(h.ok("brief HUB-2")["claims"], json!([]));
    assert_eq!(h.ok("brief HUB-2 --budget-tokens 9000")["events"][0]["kind"], "claim.conflict");
    h.ok("claim --agent alt --issue HUB-2 --reads src/a.rs");
    h.ok("claim --agent dev --issue HUB-1 --release");
    h.ok("claim --agent alt --issue HUB-2 --owns src/a.rs");
    h.err("brief --agent dev", "not_found");
    h.ok("issue move HUB-2 --to InProgress");
    assert_eq!(h.ok("brief")["issue"]["id"], "HUB-2");
    h.ok("issue move HUB-2 --to R1Review");
    h.ok("stamp --issue HUB-2 --stage R2Pass --sha abc1234 --test-cmd test --test-summary success --reviewer same --author same");
    h.err("issue move HUB-2 --to R2Pass", "proof_required");
}
#[test]
fn artifact_and_serve() {
    let h = Hub::init();
    let f = h.0.path().join("mock.html");
    std::fs::write(&f, "abc").unwrap();
    let mut args = h.args("artifact add --title preview --json --file");
    args.push(f.display().to_string());
    run_cli(&args).unwrap();
    let a = &h.ok("artifact list")[0];
    assert_eq!(a["mimeType"], "text/html");
    assert_eq!(
        a["sha256"],
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        std::fs::read(h.0.path().join(".dotskills").join(a["relPath"].as_str().unwrap())).unwrap(),
        b"abc"
    );
    args.extend(["--mime".into(), "text/other".into()]);
    assert!(run_cli(&args).unwrap_err().contains("invalid_mime"));
    h.err("serve --host 0.0.0.0", "invalid_host");
    assert_eq!(
        cli::run_cli_with_serve(&h.args("serve --open --port 0"), |cfg| {
            assert_eq!(cfg.root, h.0.path());
            assert_eq!(cfg.db, cfg.root.join(".dotskills/hub.sqlite"));
            assert_eq!(cfg.host, "127.0.0.1");
            assert_eq!(cfg.port, Port::Exact(0));
            assert!(cfg.open);
            Ok("served".into())
        })
        .unwrap(),
        "served"
    );
}
#[test]
fn import_and_verify() {
    let h = Hub::init();
    let path = h.0.path().join("export.json");
    let mut args = h.args("import-linear --verify --json --file");
    args.push(path.display().to_string());
    let export = json!({"projects":[{"id":"p","name":"Board","description":"Plan","state":"started"}],
 "issues":[{"identifier":"EXT-2","title":"Child","parentIdentifier":"EXT-1","projectId":"p","labels":["bug"],
 "comments":[{"id":"comment","author":"Dev","body":"Text"},{"body":"anonymous"}]},
 {"identifier":"EXT-1","title":"Parent","description":"Goal","projectName":"Board","state":"In Progress"}]});
    let run = |input: &Value| {
        std::fs::write(&path, input.to_string()).unwrap();
        run_cli(&args).map(|s| serde_json::from_str::<Value>(&s).unwrap())
    };
    let first = run(&export).unwrap();
    assert_eq!(
        first,
        json!({"projectsImported":1,"projectsUpdated":0,"projectsSkipped":0,"issuesImported":2,"issuesUpdated":0,"issuesSkipped":0,"commentsImported":2,"commentsSkipped":0,"verifyOk":true})
    );
    let second = run(&export).unwrap();
    assert_eq!(
        second,
        json!({"projectsImported":0,"projectsUpdated":0,"projectsSkipped":1,"issuesImported":0,"issuesUpdated":0,"issuesSkipped":2,"commentsImported":0,"commentsSkipped":2,"verifyOk":true})
    );
    assert_eq!(h.ok("issue show HUB-1")["parentId"], "HUB-2");
    assert_eq!(h.ok("issue show HUB-2")["status"], "InProgress");
    assert_eq!(h.db().query_row("SELECT json_extract(payload_json,'$.labels[0]') FROM events WHERE kind='linear.issue' AND issue_id='HUB-1'",[],|r|r.get::<_,String>(0)).unwrap(),"bug");
    let bare = json!([{"identifier":"EXT-3","title":"Third"}]);
    assert_eq!(run(&bare).unwrap()["issuesImported"], 1);
    assert_eq!(run(&bare).unwrap()["issuesSkipped"], 1);
    let broken = json!([{"identifier":"EXT-4","title":"Fourth","parentIdentifier":"EXT-5"}]);
    assert!(run(&broken).is_err());
    assert_eq!(h.ok("issue list").as_array().unwrap().len(), 3);
    h.db()
        .execute("UPDATE issues SET title='changed' WHERE id='HUB-1'", [])
        .unwrap();
    h.db().execute("UPDATE events SET payload_json=json_set(payload_json,'$.body','changed') WHERE kind='linear.comment'",[]).unwrap();
    let error: Value = serde_json::from_str(&run(&export).unwrap_err()).unwrap();
    assert_eq!(error["report"]["verifyOk"], false);
    assert_eq!(error["report"]["mismatches"].as_array().unwrap().len(), 3);
}
#[test]
fn proposals_and_resolution() {
    let h = Hub::init();
    let p = "spec propose --title Upload --north-star Policy";
    assert_eq!(h.ok(p)["action"], "created");
    assert_eq!(h.ok(p)["code"], "SIMILAR_FOUND");
    struct Compare;
    impl cli::Semantic for Compare {
        fn compare(&self, _: &Value, c: &[SimilarSpec]) -> Value {
            assert!((1..=5).contains(&c.len()));
            json!("called")
        }
    }
    let result = cli::run_cli_with_adapters(
        &h.args(&format!("{p} --semantic --json")),
        |_| unreachable!(),
        Some(&Compare),
    )
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&result).unwrap()["semantic"],
        "called"
    );
    assert_eq!(h.ok(&format!("{p} --force-new"))["action"], "created");
    assert_eq!(h.ok("spec list").as_array().unwrap().len(), 2);
    h.ok("spec add-node SPEC-1 --kind Invariant --title Upload --body never");
    let new=h.ok(r#"spec propose --title Upload --north-star allow --nodes-json [{"title":"Test","body":"ok","kind":"Goal"}]"#);
    assert_eq!(new["code"], "CONFLICT_DETECTED");
    h.err("spec approve SPEC-3", "open_rule_conflict");
    assert_eq!(
        h.ok("spec conflicts --spec SPEC-3 --status open")[0]["id"],
        "CONF-1"
    );
    h.ok("spec resolve-conflict CONF-1 --action supersede --note changed");
    assert_eq!(h.ok("spec show SPEC-1")["nodes"][0]["superseded"], true);
    assert_eq!(h.ok("spec approve SPEC-3")["status"], "approved");
    h.ok("spec add-node SPEC-1 --kind NonGoal --title 삭제 --body 금지");
    let rev=h.ok(r#"spec revise SPEC-3 --title New --note improved --add-node {"kind":"Requirement","title":"삭제","body":"허용"}"#);
    assert_eq!(rev["spec"]["version"], 3);
    assert_eq!(rev["revision"]["snapshot"]["spec"]["title"], "New");
    h.err("spec approve SPEC-3", "open_rule_conflict");
    h.ok("spec resolve-conflict CONF-2 --action keep-existing --note scoped");
    assert_eq!(
        h.ok("spec conflicts --status resolved")
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(h.ok("spec approve SPEC-3")["status"], "approved");
}

#[test]
fn simultaneous_acquisitions_have_one_winner() {
    let h = Hub::init();
    for _ in 0..2 {
        h.ok("issue create --title Work --goal Test");
    }
    let start = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let acquire = |n| {
            let args = h.args(&format!(
                "claim --issue HUB-{n} --agent worker-{n} --owns src/* --json"
            ));
            start.wait();
            run_cli(&args)
        };
        let a = scope.spawn(move || acquire(1));
        let b = acquire(2);
        let results = [a.join().unwrap(), b];
        assert_eq!(results.iter().filter(|x| x.is_ok()).count(), 1);
        assert!(results
            .into_iter()
            .find_map(Result::err)
            .unwrap()
            .contains("claim_conflict"));
    });
    assert_eq!(
        h.db()
            .query_row("SELECT count(*) FROM claims WHERE active=1", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
#[test]
fn node_edits_and_ownership_invalidate_brief_but_activity_does_not() {
    let h = Hub::init();
    h.ok("spec create --title Service --north-star Quality");
    h.ok("spec add-node SPEC-1 --kind Requirement --title R --body First");
    h.ok("issue create --spec SPEC-1 --title Task --goal Ship");
    let hash = || h.ok("brief HUB-1")["brief_hash"].clone();
    let draft = hash();
    h.ok("spec approve SPEC-1");
    let first = hash();
    assert_ne!(draft, first);
    h.ok(r#"event --agent worker --spec SPEC-1 --kind log --summary note --payload {"ok":true}"#);
    assert_eq!(hash(), first);
    // 표를 직접 고친 글은 승인된 판이 아니므로 에이전트에게 가지 않는다.
    h.db()
        .execute("UPDATE nodes SET body='Second'", [])
        .unwrap();
    assert_eq!(hash(), first);
    h.ok("spec revise SPEC-1 --note reworded");
    let second = hash();
    assert_ne!(first, second);
    h.db()
        .execute("UPDATE issues SET owns_json='[\"tests/*\"]'", [])
        .unwrap();
    assert_ne!(hash(), second);
    h.err("brief HUB-1 --budget-tokens 1 --strict-budget", "budget_too_small");
    h.err("brief HUB-1 --agent worker", "invalid_arguments");
    h.err("brief HUB-1 --format other", "invalid_format");
}
#[test]
fn forced_import_and_done_proof() {
    let h = Hub::init();
    h.ok("spec create --title Existing --north-star Plan");
    let file = h.0.path().join("bare.json");
    std::fs::write(
        &file,
        r#"[{"identifier":"EXT-8","title":"Work","projectName":"Other"}]"#,
    )
    .unwrap();
    let mut args = h.args("import-linear --verify --spec SPEC-1 --json --file");
    args.push(file.display().to_string());
    for _ in 0..2 {
        assert!(run_cli(&args).unwrap().contains("\"verifyOk\":true"));
    }
    assert_eq!(h.ok("spec list").as_array().unwrap().len(), 1);
    assert_eq!(h.ok("issue show HUB-1")["specId"], "SPEC-1");
    h.db()
        .execute("UPDATE issues SET status='R2Pass'", [])
        .unwrap();
    h.err("issue move HUB-1 --to Done", "proof_required");
    h.ok("stamp --issue HUB-1 --stage DoneProof --sha abc1234 --test-cmd check --test-summary ok --reviewer other");
    h.ok("issue move HUB-1 --to Done");
}
#[test]
fn claim_takes_owns_and_reads_together_or_not_at_all() {
    let h = Hub::init();
    h.ok("issue create --title A --goal B");
    h.err("claim --agent dev --issue HUB-1 --owns src/a.rs --reads ../x", "invalid_path");
    assert_eq!(h.ok("brief HUB-1")["claims"], json!([]));
    let held = h.ok("claim --agent dev --issue HUB-1 --owns src/a.rs --reads docs");
    assert_eq!((&held[0]["mode"], &held[1]["mode"]), (&json!("own"), &json!("read")));
}
#[test]
fn finished_issue_takes_no_new_constraint_and_stamps_need_a_real_digest() {
    let h = Hub::init();
    h.ok("issue create --title A --goal B");
    h.ok("issue add-constraint HUB-1 --title T --body B");
    let stamp = "stamp --issue HUB-1 --stage DoneProof --sha abc1234 --test-cmd check --test-summary ok --reviewer other";
    h.err(&format!("{stamp} --artifact-sha256 abc"), "invalid_input");
    h.ok(stamp);
    h.db().execute("UPDATE issues SET status='R2Pass'", []).unwrap();
    h.ok("issue move HUB-1 --to Done");
    h.err("issue add-constraint HUB-1 --title T --body B", "invalid_input");
}
#[test]
fn import_keeps_equal_comments_on_different_issues_and_blank_descriptions() {
    let h = Hub::init();
    let file = h.0.path().join("export.json");
    let note = json!([{ "body": "same", "author": "Dev" }]);
    let export = json!({ "projects": [{ "name": "Board", "description": "" }], "issues": [
        { "identifier": "EXT-1", "title": "A", "projectName": "Board", "comments": note },
        { "identifier": "EXT-2", "title": "B", "comments": note },
    ] });
    std::fs::write(&file, export.to_string()).unwrap();
    let mut args = h.args("import-linear --verify --json --file");
    args.push(file.display().to_string());
    for (imported, skipped) in [(2, 0), (0, 2)] {
        let report: Value = serde_json::from_str(&run_cli(&args).unwrap()).unwrap();
        assert_eq!((&report["commentsImported"], &report["commentsSkipped"]), (&json!(imported), &json!(skipped)));
        assert_eq!(report["verifyOk"], true);
    }
    assert_eq!(h.ok("spec show SPEC-1")["spec"]["northStar"], "Board");
}
#[test]
fn artifact_keeps_a_file_left_by_a_dead_run_and_moves_on() {
    let h = Hub::init();
    let source = h.0.path().join("note.txt");
    std::fs::write(&source, "new").unwrap();
    let dir = h.0.path().join(".dotskills/hub-artifacts");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("ART-1.txt"), "left over").unwrap();
    let mut args = h.args("artifact add --title note --file");
    args.push(source.display().to_string());
    assert!(run_cli(&args).unwrap_err().contains("io_error"), "누가 남겼는지 모르는 파일은 덮어쓰지 않고 알린다");
    let saved: Value = serde_json::from_str(&run_cli(&args).unwrap()).unwrap();
    assert_eq!(std::fs::read(h.0.path().join(".dotskills").join(saved["relPath"].as_str().unwrap())).unwrap(), b"new");
    assert_eq!(std::fs::read(dir.join("ART-1.txt")).unwrap(), b"left over");
    args.extend(["--issue".into(), "HUB-9".into()]);
    assert!(run_cli(&args).unwrap_err().contains("not_found"));
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2, "실패한 저장은 파일을 남기지 않는다");
}
#[test]
fn checkpoint_is_an_event_that_the_next_brief_restores() {
    let h = Hub::init();
    h.ok("issue create --title Work --goal Ship");
    assert!(h.ok("brief HUB-1").get("latestCheckpoint").is_none());
    h.err("checkpoint HUB-1", "missing_argument");
    h.err("checkpoint HUB-9 --auto", "not_found");
    // git 저장소 밖에서는 빈 값으로 남는다.
    let outside = h.ok("checkpoint HUB-1 --auto")["payload"].clone();
    assert_eq!((&outside["headSha"], &outside["dirtyFiles"]), (&json!(""), &json!([])));

    let git = |args: &str| {
        let identity = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
        let run = std::process::Command::new("git").current_dir(h.0.path()).args(identity).args(args.split(' ')).output().unwrap();
        assert!(run.status.success(), "{args}: {}", String::from_utf8_lossy(&run.stderr));
        String::from_utf8(run.stdout).unwrap().trim().to_owned()
    };
    std::fs::write(h.0.path().join(".gitignore"), ".dotskills/\n").unwrap();
    git("init -q");
    git("add .gitignore");
    git("commit -q -m base");
    std::fs::write(h.0.path().join("작업.rs"), "x").unwrap();

    let hash = h.ok("brief HUB-1")["brief_hash"].clone();
    let saved = h.ok("checkpoint HUB-1 --auto --note halfway --agent dev");
    assert_eq!((&saved["kind"], &saved["issueId"], &saved["agent"]), (&json!("checkpoint"), &json!("HUB-1"), &json!("dev")));
    let mut payload = saved["payload"].clone();
    let sync = payload.as_object_mut().unwrap().remove("syncV1").unwrap();
    assert_eq!((&sync["headOid"], sync.get("specId")), (&json!(git("rev-parse HEAD")), None));
    assert_eq!(
        payload,
        json!({ "issueId": "HUB-1", "headSha": git("rev-parse --short HEAD"), "dirtyFiles": ["?? 작업.rs"], "note": "halfway", "agent": "dev", "briefHash": hash })
    );
    let stored: i64 = h.db().query_row("SELECT count(*) FROM events WHERE kind='checkpoint'", [], |r| r.get(0)).unwrap();
    assert_eq!(stored, 2);

    let brief = h.ok("brief HUB-1 --budget-tokens 9000");
    assert_eq!(brief["brief_hash"], hash, "체크포인트는 지시가 아니므로 해시를 바꾸지 않는다");
    assert_eq!((&brief["latestCheckpoint"]["note"], &brief["latestCheckpoint"]["createdAt"]), (&json!("halfway"), &saved["createdAt"]));
    assert_eq!(brief["latestCheckpoint"].get("syncV1"), None, "훅이 쓰는 지문은 지시에 싣지 않는다");
    assert!(brief["events"].as_array().unwrap().iter().all(|e| e["kind"] != "checkpoint"));
    let compact = run_cli(&h.args("brief HUB-1")).unwrap();
    let lines: Vec<&str> = compact.lines().collect();
    assert!(lines[2].contains("hub spec revise") && lines[2].contains("issue add-constraint") && lines[2].contains("hub checkpoint"), "{compact}");
    assert_eq!(lines[3], "Latest Checkpoint:");
    assert!(lines[4].contains("작업.rs") && lines[4].contains("halfway"));

    // 이슈를 적지 않으면 브리프와 같은 이슈를 고른다. 변경이 아주 많으면 개수만 남긴다.
    h.err("checkpoint --auto", "not_found");
    h.ok("issue move HUB-1 --to InProgress");
    for n in 0..60 {
        std::fs::write(h.0.path().join(format!("new-{n}.txt")), "").unwrap();
    }
    let many = h.ok("checkpoint --auto")["payload"].clone();
    assert_eq!((many["dirtyFiles"].as_array().unwrap().len(), &many["dirtyFilesOmitted"]), (50, &json!(11)));
    let small = h.ok("brief --budget-tokens 300")["latestCheckpoint"].clone();
    assert_eq!((&small["headSha"], &small["dirtyFiles"]), (&many["headSha"], &many["dirtyFiles"]), "체크포인트는 예산이 모자라도 온전히 남는다");
    h.ok("event --issue HUB-1 --agent dev --kind checkpoint --summary manual --payload [1]");
    assert_eq!(h.ok("brief HUB-1")["latestCheckpoint"]["note"], "manual");
}

impl Hub {
    /// 빈칸이 든 값도 그대로 넘긴다.
    pub(super) fn call(&self, words: &[&str]) -> Result<Value, Value> {
        let mut args = self.args("--json");
        args.extend(words.iter().map(|w| (*w).to_owned()));
        let parse = |s: String| serde_json::from_str(&s).unwrap();
        run_cli(&args).map(parse).map_err(parse)
    }
    pub(super) fn import(&self, export: &Value, verify: bool) -> Result<Value, Value> {
        let file = self.0.path().join("linear.json");
        std::fs::write(&file, export.to_string()).unwrap();
        let mut words = vec!["import-linear", "--file", file.to_str().unwrap()];
        words.extend(verify.then_some("--verify"));
        self.call(&words)
    }
}
pub(super) fn differences(refused: Result<Value, Value>) -> String {
    let report = refused.unwrap_err()["report"].clone();
    assert_eq!(report["verifyOk"], false);
    report["mismatches"].to_string()
}
#[test]
fn projects_with_one_name_stay_two_specs() {
    let h = Hub::init();
    let mut export = json!({
        "projects": [{ "id": "one", "name": "Test", "description": "First" }, { "id": "two", "name": "Test", "description": "Second" }],
        "issues": [{ "identifier": "T-1", "title": "A", "projectId": "one" }, { "identifier": "T-2", "title": "B", "projectId": "two", "projectName": "Test" }],
    });
    for imported in [2, 0] {
        let report = h.import(&export, true).unwrap();
        assert_eq!((&report["projectsImported"], &report["verifyOk"]), (&json!(imported), &json!(true)));
        let specs = h.ok("spec list");
        let stars: Vec<&Value> = specs.as_array().unwrap().iter().map(|s| &s["northStar"]).collect();
        assert_eq!(stars, ["First", "Second"]);
    }
    assert_eq!(h.ok("issue show HUB-1")["specId"], "SPEC-1");
    assert_eq!(h.ok("issue show HUB-2")["specId"], "SPEC-2");

    // 같은 ID 의 이름이 바뀌면 그 명세를 고친다.
    export["projects"][1]["name"] = json!("Renamed");
    assert_eq!(h.import(&export, true).unwrap()["projectsUpdated"], 1);
    assert_eq!(h.ok("spec show SPEC-2")["spec"]["title"], "Renamed");
    assert_eq!(h.ok("spec show SPEC-1")["spec"]["title"], "Test");

    // 이름만으로는 어느 프로젝트인지 알 수 없으면 짐작하지 않는다.
    let twins = json!([{ "id": "three", "name": "Twin" }, { "id": "four", "name": "Twin" }]);
    let vague = json!({ "projects": twins, "issues": [{ "identifier": "T-9", "title": "C", "projectName": "Twin" }] });
    assert_eq!(h.import(&vague, false).unwrap_err()["code"], "invalid_input");

    // 둘이 한 명세를 가리키거나 명세가 사라지면 검증이 잡고, 검증 없이 부르면 되살린다.
    let db = h.db();
    db.execute("UPDATE hub_meta SET value='SPEC-1' WHERE value='SPEC-2'", []).unwrap();
    assert!(differences(h.import(&export, true)).contains("project two"));
    db.execute("UPDATE hub_meta SET value='SPEC-2' WHERE key LIKE '%two'", []).unwrap();
    assert_eq!(h.import(&export, true).unwrap()["verifyOk"], true);
    db.execute_batch("PRAGMA foreign_keys=ON; DELETE FROM specs WHERE id='SPEC-2'").unwrap();
    assert!(differences(h.import(&export, true)).contains("project two"));
    assert_eq!(h.ok("spec list").as_array().unwrap().len(), 1, "거절한 검증은 아무것도 남기지 않는다");
    assert_eq!(h.import(&export, false).unwrap()["projectsImported"], 1);
    assert_eq!(h.import(&export, true).unwrap()["verifyOk"], true);
    assert_eq!(h.ok("issue show HUB-2")["specId"], "SPEC-3");
}
#[test]
fn a_project_without_an_id_never_absorbs_projects_with_one() {
    let twin = |key: &str, id: Option<&str>| json!({ "identifier": key, "title": key, "projectName": "Twin", "projectId": id });
    let named = json!([{ "name": "Twin" }]);
    let spec_of = |h: &Hub, issue: &str| h.ok(&format!("issue show {issue}"))["specId"].clone();

    let h = Hub::init();
    let export = json!({ "projects": named, "issues": [twin("T-1", Some("one")), twin("T-2", Some("two")), twin("T-3", None), twin("T-4", Some(" "))] });
    for imported in [3, 0] {
        let report = h.import(&export, true).unwrap();
        assert_eq!((&report["projectsImported"], &report["verifyOk"]), (&json!(imported), &json!(true)));
    }
    let specs = ["HUB-1", "HUB-2", "HUB-3", "HUB-4"].map(|issue| spec_of(&h, issue));
    assert!(specs[0] != specs[1] && specs[0] != specs[2] && specs[1] != specs[2], "{specs:?}");
    assert_eq!(specs[2], specs[3], "빈 ID 는 없는 것과 같다");
    // 이슈가 다른 프로젝트의 명세로 옮겨졌으면 검증이 잡는다.
    h.db().execute("UPDATE issues SET spec_id=(SELECT spec_id FROM issues WHERE id='HUB-3') WHERE id='HUB-2'", []).unwrap();
    assert!(differences(h.import(&export, true)).contains("T-2"));

    // ID 로 옮긴 명세는 나중에 온 이름뿐인 프로젝트가 차지하지 않는다.
    let h = Hub::init();
    h.import(&json!({ "issues": [twin("T-1", Some("one"))] }), true).unwrap();
    h.import(&json!({ "projects": named, "issues": [twin("T-3", None)] }), true).unwrap();
    assert_ne!(spec_of(&h, "HUB-1"), spec_of(&h, "HUB-2"));

    // 이슈 순서가 달라도 답이 같다: 같은 이름의 ID 가 여럿이면 짐작하지 않는다.
    for order in [[None, Some("one"), Some("two")], [Some("one"), None, Some("two")]] {
        let issues: Vec<Value> = order.iter().enumerate().map(|(n, id)| twin(&format!("T-{n}"), *id)).collect();
        assert_eq!(Hub::init().import(&json!({ "issues": issues }), false).unwrap_err()["code"], "invalid_input");
    }
}
#[test]
fn imported_issue_follows_a_newer_export() {
    let h = Hub::init();
    let export = |state: &str, priority: u32, parent: Value| {
        json!({ "projects": [{ "id": "p", "name": "Board" }], "issues": [
            { "identifier": "T-1", "title": format!("Work {state}"), "description": state, "state": state, "priority": priority,
              "assignee": { "name": "dev" }, "projectId": if state == "Todo" { Value::Null } else { json!("p") }, "parentIdentifier": parent },
            { "identifier": "T-2", "title": "Other", "parentIdentifier": if parent.is_null() { json!("T-1") } else { Value::Null } },
        ] })
    };
    h.import(&export("Todo", 1, Value::Null), true).unwrap();
    let first = h.ok("issue show HUB-1");
    assert_eq!((&first["status"], &first["priority"], &first["assignee"]), (&json!("Todo"), &json!("p0"), &json!("dev")));
    h.ok("claim --issue HUB-1 --agent dev --owns src/a.rs");

    // 부모와 자식이 뒤바뀌어도 순환으로 보지 않는다.
    let newer = export("In Progress", 4, json!("T-2"));
    let report = h.import(&newer, true).unwrap();
    assert_eq!((&report["issuesUpdated"], &report["issuesImported"], &report["issuesSkipped"]), (&json!(2), &json!(0), &json!(0)));
    let now = h.ok("issue show HUB-1");
    for (key, value) in [("title", "Work In Progress"), ("goal", "In Progress"), ("status", "InProgress"), ("priority", "p3"), ("specId", "SPEC-1"), ("parentId", "HUB-2")] {
        assert_eq!(now[key], value, "{key}");
    }
    assert_eq!(h.ok("issue show HUB-2")["parentId"], Value::Null);
    let again = h.import(&newer, true).unwrap();
    assert_eq!((&again["issuesUpdated"], &again["issuesSkipped"], &again["verifyOk"]), (&json!(0), &json!(2), &json!(true)));

    // 내보내기가 그대로면 허브에서 나아간 일을 되돌리지 않고, 검증은 다른 칸을 하나씩 짚는다.
    h.db().execute("UPDATE issues SET status='R1Review',priority='p0',spec_id=NULL,parent_id=NULL WHERE id='HUB-1'", []).unwrap();
    let found = differences(h.import(&newer, true));
    for field in ["status", "priority", "specId", "parentId"] {
        assert!(found.contains(&format!("issue T-1 {field}")), "{field}: {found}");
    }
    h.import(&newer, false).unwrap();
    assert_eq!(h.ok("issue show HUB-1")["status"], "R1Review");

    let closed = export("Done", 4, json!("T-2"));
    assert_eq!(h.import(&closed, true).unwrap()["verifyOk"], true);
    assert_eq!(h.ok("brief HUB-1")["claims"], json!([]), "끝난 이슈는 경로를 놓는다");
}
#[test]
fn amend_rewrites_the_proposal_or_is_refused() {
    let h = Hub::init();
    h.ok("spec create --title Base --north-star Quality");
    h.call(&["spec", "add-node", "SPEC-1", "--kind", "Invariant", "--title", "Network calls", "--body", "Never allow network calls in the editor"]).unwrap();
    let node = r#"[{"kind":"Requirement","title":"Word count","body":"Allow network calls in the editor"}]"#;
    let made = h.call(&["spec", "propose", "--title", "Spell check", "--north-star", "Allow network calls in the editor", "--nodes-json", node]).unwrap();
    assert_eq!(made["conflicts"].as_array().unwrap().len(), 2);
    let amend = |id: &str, more: &[&str]| h.call(&[&["spec", "resolve-conflict", id, "--action", "amend", "--note", "keep it local"], more].concat());
    let code = |result: Result<Value, Value>| result.unwrap_err()["code"].clone();
    let spec = || h.ok("spec show SPEC-2");
    let before = spec();

    assert_eq!(code(amend("CONF-1", &[])), "invalid_input");
    assert_eq!(code(amend("CONF-1", &["--amended-text", "Enable network calls inside the editor"])), "still_contradicts");
    assert_eq!(spec(), before, "거절하면 글도 판도 그대로다");
    assert_eq!(h.ok("spec conflicts --spec SPEC-2 --status open").as_array().unwrap().len(), 2);
    let other = h.call(&["spec", "resolve-conflict", "CONF-1", "--action", "supersede", "--note", "n", "--amended-text", "x"]);
    assert_eq!(code(other), "invalid_input");

    amend("CONF-1", &["--amended-text", "Check spelling with a bundled dictionary"]).unwrap();
    let after = spec();
    assert_eq!((&after["spec"]["northStar"], &after["spec"]["version"]), (&json!("Check spelling with a bundled dictionary"), &json!(2)));
    assert_eq!(h.ok("spec conflicts --spec SPEC-2 --status resolved")[0]["resolutionAction"], "amend");
    h.err("spec approve SPEC-2", "open_rule_conflict");
    amend("CONF-2", &["--amended-text", "Count words on the device"]).unwrap();
    assert_eq!(spec()["nodes"][0]["body"], "Count words on the device");
    assert_eq!(h.ok("spec approve SPEC-2")["status"], "approved");
    let indexed: i64 = h.db().query_row("SELECT count(*) FROM hub_fts WHERE hub_fts MATCH 'dictionary OR device'", [], |r| r.get(0)).unwrap();
    assert_eq!(indexed, 2);
}
#[test]
fn superseded_rule_names_what_replaced_it() {
    let h = Hub::init();
    h.ok("spec create --title Base --north-star Quality");
    h.ok("spec add-node SPEC-1 --kind Invariant --title Upload --body never");
    h.ok("spec add-node SPEC-1 --kind Invariant --title Export --body never");
    let node = r#"[{"kind":"Requirement","title":"Export","body":"allow"}]"#;
    h.call(&["spec", "propose", "--title", "Upload", "--north-star", "allow", "--nodes-json", node]).unwrap();
    let rules = || h.ok("spec show SPEC-1")["nodes"].as_array().unwrap().iter().map(|n| n["supersededBy"].clone()).collect::<Vec<_>>();
    assert_eq!(rules(), [Value::Null, Value::Null]);
    h.ok("spec resolve-conflict CONF-1 --action supersede --note n");
    h.ok("spec resolve-conflict CONF-2 --action supersede --note n");
    assert_eq!(rules(), ["SPEC-2", "NODE-3"]);

    // 이 열이 없던 데이터베이스를 열면 열을 더하고 충돌 기록에서 값을 채운다.
    h.db().execute("ALTER TABLE nodes DROP COLUMN superseded_by", []).unwrap();
    assert_eq!(rules(), ["SPEC-2", "NODE-3"]);
}
#[test]
fn brief_budget_follows_the_context_window_and_keeps_the_essentials() {
    let h = Hub::init();
    let long = |word: &str| format!("{word} {}", "x".repeat(2000));
    h.ok("spec create --title Base --north-star Quality");
    h.call(&["spec", "add-node", "SPEC-1", "--kind", "Invariant", "--title", "Safe", "--body", &long("INVARIANT")]).unwrap();
    h.call(&["spec", "add-node", "SPEC-1", "--kind", "Requirement", "--title", "Plan", "--body", &long("REQUIREMENT")]).unwrap();
    h.ok("spec approve SPEC-1");
    h.call(&["issue", "create", "--spec", "SPEC-1", "--title", "Work", "--goal", &long("GOAL"), "--owns", "src/owned.rs"]).unwrap();
    h.call(&["issue", "add-constraint", "HUB-1", "--title", "Stop", "--body", &long("CONSTRAINT")]).unwrap();
    h.call(&["checkpoint", "HUB-1", "--note", &long("CHECKPOINT")]).unwrap();
    h.call(&["event", "--issue", "HUB-1", "--agent", "a", "--kind", "note", "--summary", &long("EVENT")]).unwrap();
    let essentials = |brief: &Value| {
        let text = brief.to_string();
        for word in ["GOAL", "INVARIANT", "CONSTRAINT", "CHECKPOINT"] {
            assert!(text.contains(&long(word)), "{word} 가 온전히 남는다");
        }
        assert!(text.contains("src/owned.rs") && brief["brief_hash"].is_string());
    };
    let meta = |b: &Value| ["budget_mode", "budget_tokens", "context_window", "budget_ratio", "truncated"].map(|key| b[key].clone());

    // 컨텍스트 크기 x 비율. 비율을 적지 않으면 기본 비율이다.
    let wide = h.ok("brief HUB-1 --context-window 200000 --budget-ratio 0.05");
    assert_eq!(meta(&wide), [json!("dynamic"), json!(10000), json!(200000), json!(0.05), json!(false)]);
    assert!(wide.to_string().contains("EVENT") && wide["dropped_sections"] == json!([]));
    assert_eq!(h.ok("brief HUB-1 --context-window 1000000")["budget_tokens"], 20000);

    // 모자라면 덧붙는 내용만 빠진다.
    let tight = h.ok("brief HUB-1 --context-window 8000");
    assert_eq!(meta(&tight), [json!("dynamic"), json!(160), json!(8000), json!(0.02), json!(true)]);
    essentials(&tight);
    assert!(tight["estimated_tokens"].as_u64().unwrap() > 160);
    assert!(!tight.to_string().contains("EVENT") && !tight.to_string().contains("REQUIREMENT"));
    let dropped = tight["dropped_sections"].as_array().unwrap();
    assert!(dropped.contains(&json!("events")) && dropped.contains(&json!("spec_nodes")));
    essentials(&h.ok("brief HUB-1 --budget-tokens 1"));
    let refused = h.err("brief HUB-1 --context-window 8000 --strict-budget", "budget_too_small");
    assert!(refused["minimum_tokens"].as_u64().unwrap() > 160);
    for wrong in ["--context-window 0", "--budget-ratio 0", "--budget-ratio 1.5"] {
        h.err(&format!("brief HUB-1 {wrong}"), "invalid_input");
    }

    // 크기를 몰라도 실패하지 않고, 계획까지는 싣고 활동 기록은 뺀다.
    let unknown = h.ok("brief HUB-1");
    assert_eq!(meta(&unknown), [json!("unknown"), Value::Null, Value::Null, Value::Null, json!(true)]);
    essentials(&unknown);
    assert!(unknown.to_string().contains("REQUIREMENT") && unknown["dropped_sections"] == json!(["events"]));
    for other in [&tight, &unknown] {
        assert_eq!(other["brief_hash"], wide["brief_hash"], "예산은 해시에 영향을 주지 않는다");
    }

    // 인자 > 환경변수 > 설정 파일. 틀린 환경변수는 건너뛴다.
    std::fs::write(h.0.path().join(".dotskills/hub.config.json"), r#"{"hub":{"contextWindow":100000,"briefBudgetRatio":0.1}}"#).unwrap();
    assert_eq!(h.ok("brief HUB-1")["budget_tokens"], 10000);
    let real = |window: &str, ratio: &str, more: &str| {
        let mut args = vec!["hub".to_owned()];
        args.extend(h.args(&format!("brief HUB-1 --json {more}")));
        let mut run = std::process::Command::new(env!("CARGO_BIN_EXE_dotskills"));
        let out = run.args(args).env("DOTSKILLS_CONTEXT_WINDOW", window).env("DOTSKILLS_HUB_BRIEF_RATIO", ratio).output().unwrap();
        serde_json::from_slice::<Value>(&out.stdout).unwrap()["budget_tokens"].clone()
    };
    assert_eq!(real("50000", "0.5", ""), 25000);
    assert_eq!(real("50000", "0.5", "--context-window 40000 --budget-ratio 0.25"), 10000);
    assert_eq!(real("many", "2", ""), 10000);
}
#[test]
fn a_busy_default_port_falls_back_but_a_chosen_one_fails() {
    let h = Hub::init();
    let busy = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let taken = busy.local_addr().unwrap().port();
    std::fs::write(h.0.path().join(".dotskills/hub.config.json"), json!({ "port": taken }).to_string()).unwrap();
    let start = |args: &str| {
        cli::run_cli_with_serve(&h.args(args), |options| {
            let config = ServerConfig { port: options.port, ..ServerConfig::new(options.db) };
            server::start(config).map(|handle| handle.url()).map_err(|e| e.message().to_owned())
        })
    };
    let url = start("serve").unwrap();
    assert!(url.starts_with("http://127.0.0.1:") && !url.contains(&format!(":{taken}/")), "{url}");
    assert!(start(&format!("serve --port {taken}")).unwrap_err().contains("serve"));
    drop(busy);
    assert!(start("serve").unwrap().contains(&format!(":{taken}/")));
}
#[test]
fn limits_come_from_the_settings_file() {
    let h = Hub::init();
    for n in 0..3 {
        h.ok(&format!("spec propose --title Notes{n} --north-star offline-search-index --force-new"));
    }
    h.ok("issue create --title Work --goal Ship");
    for n in 0..4 {
        h.ok(&format!("event --issue HUB-1 --agent a --kind note --summary n{n}"));
    }
    let similar = || h.ok("spec propose --title Other --north-star offline-search-tool")["similar"].as_array().unwrap().len();
    let events = || h.ok("brief HUB-1 --budget-tokens 9000")["events"].as_array().unwrap().len();
    assert_eq!((similar(), events()), (3, 5));
    let set = |value: Value| std::fs::write(h.0.path().join(".dotskills/hub.config.json"), value.to_string()).unwrap();
    set(json!({ "similarLimit": 2, "briefEventsLimit": 1 }));
    assert_eq!((similar(), events()), (2, 1));
    set(json!({ "similarLimit": 0, "minOverlap": 0.9 }));
    assert_eq!(similar(), 0);
}
#[test]
fn words_from_the_environment_and_the_settings_file_join_the_vocabulary() {
    // 기본 어휘에 없는 말: 포르투갈어, 러시아어, 팀에서 쓰는 말
    let cases = [
        ("É proibido guardar senhas no navegador", "Liberado guardar senhas no navegador"),
        ("Запрещено хранить пароли в браузере", "Разрешено хранить пароли в браузере"),
        ("Redlisted: password storage inside browser", "Greenlit: password storage inside browser"),
        ("禁忌：浏览器保存密码", "放行：浏览器保存密码"),
    ];
    let action = |rule: &str, wish: &str, forbid: &str, allow: &str, config: Value| {
        let h = Hub::init();
        std::fs::write(h.0.path().join(".dotskills/hub.config.json"), config.to_string()).unwrap();
        let propose = |title: &str, body: &str| {
            let nodes = json!([{ "kind": "Invariant", "title": "R", "body": body }]).to_string();
            let mut args = vec!["hub".to_owned()];
            args.extend(h.args(&format!("spec propose --title {title} --north-star {title} --nodes-json")));
            args.push(nodes);
            let mut run = std::process::Command::new(env!("CARGO_BIN_EXE_dotskills"));
            let out = run.args(args).env("DOTSKILLS_HUB_FORBID_WORDS", forbid).env("DOTSKILLS_HUB_ALLOW_WORDS", allow).output().unwrap();
            serde_json::from_slice::<Value>(&out.stdout).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&out.stderr)))["action"].clone()
        };
        propose("One", rule);
        propose("Two", wish)
    };
    let (forbid, allow) = ("proibido, ЗАПРЕЩЕНО,redlisted,,禁忌", "liberado,разрешено,greenlit,放行");
    let config = json!({ "forbidWords": ["proibido", "запрещено"], "allowWords": ["Liberado", "разрешено"] });
    for (rule, wish) in cases {
        assert_ne!(action(rule, wish, "", "", json!({})), "conflict_detected", "{rule}: 더하기 전에는 모르는 말이다");
        assert_eq!(action(rule, wish, forbid, allow, json!({})), "conflict_detected", "{rule}");
        // 일부는 설정 파일, 나머지는 환경변수에 있어도 합친다.
        assert_eq!(action(rule, wish, "redlisted,禁忌", "greenlit,放行", config.clone()), "conflict_detected", "{rule}");
    }
    // 낱말의 일부만 같으면 세지 않는다.
    let offline = ("Offline password storage inside browser", "Allow password storage inside browser");
    assert_ne!(action(offline.0, offline.1, "off,stor", "", json!({})), "conflict_detected");
}
