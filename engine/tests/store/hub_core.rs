//! 허브 코어: 상태 전이와 증거, 소유권 충돌, 의존 그래프, 불변 노드, 동시 쓰기.
use dotskills::hub::store::*;
use dotskills::hub::types::*;
use serde_json::json;
use std::sync::{Arc, Barrier};
use tempfile::TempDir;

fn hub() -> (TempDir, HubStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = HubStore::open_root(dir.path()).unwrap();
    (dir, store)
}

fn issue(store: &mut HubStore, title: &str, needs: &[IssueId]) -> IssueId {
    let new = NewIssue { title: title.into(), goal: "goal".into(), needs: needs.to_vec(), ..NewIssue::default() };
    store.create_issue(&new).unwrap().id
}

fn spec(store: &mut HubStore) -> SpecId {
    store.create_spec(&serde_json::from_value(json!({ "title": "Spec", "northStar": "core" })).unwrap()).unwrap().id
}

fn stamp(stage: StampStage, reviewer: &str, author: &str) -> NewStamp {
    NewStamp {
        stage,
        commit_sha: "abc1234".into(),
        test_cmd: "cargo test".into(),
        test_summary: "ok".into(),
        reviewer_model: reviewer.into(),
        author_model: author.into(),
        artifact_sha256: String::new(),
        verdict: StampVerdict::Pass,
        notes: String::new(),
    }
}

/// 규칙을 지키며 원하는 상태까지 옮긴다.
fn reach(store: &mut HubStore, id: IssueId, status: IssueStatus) {
    use IssueStatus::*;
    let path: &[IssueStatus] = match status {
        Todo => &[],
        InProgress => &[InProgress],
        R1Review => &[InProgress, R1Review],
        R1Fix => &[InProgress, R1Review, R1Fix],
        R2Pass => &[InProgress, R1Review, R2Pass],
        Done => &[InProgress, R1Review, R2Pass, Done],
        Canceled => &[Canceled],
    };
    for step in path {
        if *step == R2Pass {
            store.add_stamp(id, &stamp(StampStage::R2Pass, "model-b", "model-a")).unwrap();
        }
        store.transition_issue(id, *step, "agent").unwrap();
    }
}

fn kinds(store: &HubStore) -> Vec<String> {
    store.events_since(0, 1000).unwrap().into_iter().map(|e| e.kind).collect()
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

#[test]
fn schema_is_wal_with_every_table() {
    let (_dir, store) = hub();
    let db = rusqlite::Connection::open(store.path()).unwrap();
    assert_eq!(db.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0)).unwrap(), "wal");
    let version: String = db.query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |r| r.get(0)).unwrap();
    assert_eq!(version, "2");
    for table in [
        "hub_meta", "specs", "spec_revisions", "nodes", "issues", "claims", "stamps", "events", "artifacts", "hub_fts",
        "hub_fts_trigram", "spec_conflicts",
    ] {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get::<_, i64>(0)).unwrap();
    }
}

#[test]
fn unknown_schema_version_is_refused() {
    let (dir, store) = hub();
    let db = rusqlite::Connection::open(store.path()).unwrap();
    db.execute("UPDATE hub_meta SET value='3' WHERE key='schema_version'", []).unwrap();
    assert_eq!(HubStore::open_root(dir.path()).err().unwrap().code(), "db_error");
}

#[test]
fn ids_reject_anything_but_prefix_and_number() {
    assert_eq!("HUB-12".parse::<IssueId>().unwrap().to_string(), "HUB-12");
    assert!("HUB-2".parse::<IssueId>().unwrap() < "HUB-10".parse().unwrap());
    for bad in ["HUB-", "HUB-0", "HUB-01", "HUB-+1", "hub-1", "SPEC-1", "HUB-1 ", "HUB-1;"] {
        assert!(bad.parse::<IssueId>().is_err(), "{bad}");
    }
}

#[test]
fn every_status_pair_follows_the_contract() {
    use IssueStatus::*;
    let allowed = [
        (Todo, InProgress), (Todo, Canceled),
        (InProgress, R1Review), (InProgress, Canceled), (InProgress, Todo),
        (R1Review, R1Fix), (R1Review, R2Pass), (R1Review, Canceled),
        (R1Fix, R1Review), (R1Fix, R2Pass), (R1Fix, Canceled),
        (R2Pass, Done), (R2Pass, R1Fix),
        (Canceled, Todo),
    ];
    let (_dir, mut store) = hub();
    for from in IssueStatus::ALL {
        for to in IssueStatus::ALL {
            let id = issue(&mut store, "pair", &[]);
            reach(&mut store, id, *from);
            // 증거는 갖춰 두고 전이 규칙만 본다.
            store.add_stamp(id, &stamp(StampStage::R2Pass, "model-b", "model-a")).unwrap();
            let moved = store.transition_issue(id, *to, "agent");
            if allowed.contains(&(*from, *to)) {
                assert_eq!(moved.unwrap().status, *to, "{from} -> {to}");
            } else {
                assert_eq!(moved.unwrap_err().code(), "invalid_transition", "{from} -> {to}");
                assert_eq!(store.get_issue(id).unwrap().status, *from);
            }
        }
    }
}

#[test]
fn r2_pass_needs_evidence_from_another_model() {
    let good = || stamp(StampStage::R2Pass, "model-b", "model-a");
    let rejected = [
        ("no stamp", None),
        ("same model", Some(stamp(StampStage::R2Pass, "model-a", "model-a"))),
        ("same model, other case", Some(stamp(StampStage::R2Pass, "Model-A ", "model-a"))),
        ("no reviewer", Some(stamp(StampStage::R2Pass, " ", ""))),
        ("no commit", Some(NewStamp { commit_sha: " ".into(), ..good() })),
        ("no test", Some(NewStamp { test_cmd: String::new(), ..good() })),
        ("failed", Some(NewStamp { verdict: StampVerdict::Fail, ..good() })),
        ("wrong stage", Some(stamp(StampStage::R1Pass, "model-b", "model-a"))),
        ("done proof", Some(stamp(StampStage::DoneProof, "model-b", "model-a"))),
    ];
    let (_dir, mut store) = hub();
    for (name, evidence) in rejected {
        let id = issue(&mut store, name, &[]);
        reach(&mut store, id, IssueStatus::R1Review);
        if let Some(evidence) = evidence {
            store.add_stamp(id, &evidence).unwrap();
        }
        let error = store.transition_issue(id, IssueStatus::R2Pass, "agent").unwrap_err();
        assert_eq!(error.code(), "proof_required", "{name}");
        assert_eq!(store.get_issue(id).unwrap().status, IssueStatus::R1Review, "{name}");
    }
    let id = issue(&mut store, "author unknown", &[]);
    reach(&mut store, id, IssueStatus::R1Review);
    store.add_stamp(id, &stamp(StampStage::R2Pass, "model-b", "")).unwrap();
    store.transition_issue(id, IssueStatus::R2Pass, "agent").unwrap();
}

#[test]
fn done_needs_r2_or_done_proof() {
    let (_dir, mut store) = hub();
    let imported = |n: u32| ImportIssue {
        external_ref: format!("linear:EXT-{n}"),
        title: "moved".into(),
        goal: String::new(),
        status: IssueStatus::R2Pass,
        priority: IssuePriority::P1,
        assignee: String::new(),
        spec_id: None,
        created_at: None,
        updated_at: None,
    };
    // 옮겨 온 R2Pass 이슈에는 증거가 없다.
    let (bare, _) = store.import_issue(&imported(1)).unwrap();
    assert_eq!(store.transition_issue(bare.id, IssueStatus::Done, "a").unwrap_err().code(), "proof_required");
    store.add_stamp(bare.id, &NewStamp { commit_sha: String::new(), ..stamp(StampStage::DoneProof, "", "") }).unwrap();
    assert_eq!(store.transition_issue(bare.id, IssueStatus::Done, "a").unwrap_err().code(), "proof_required");
    store.add_stamp(bare.id, &stamp(StampStage::DoneProof, "", "")).unwrap();
    store.transition_issue(bare.id, IssueStatus::Done, "a").unwrap();

    let id = issue(&mut store, "normal", &[]);
    reach(&mut store, id, IssueStatus::Done);
    let edit = IssuePatch { title: Some("later".into()), ..IssuePatch::default() };
    assert_eq!(store.update_issue(id, &edit, "a").unwrap_err().code(), "invalid_input");
    assert_eq!(store.delete_issue(id, "a").unwrap_err().code(), "invalid_input");

    // DoneProof 만으로 검수 단계를 건너뛸 수는 없다.
    let skip = issue(&mut store, "skip", &[]);
    store.add_stamp(skip, &stamp(StampStage::DoneProof, "", "")).unwrap();
    assert_eq!(store.transition_issue(skip, IssueStatus::Done, "a").unwrap_err().code(), "invalid_transition");
}

#[test]
fn path_patterns_normalize_and_refuse_escapes() {
    for (raw, want) in [("a\\b\\c.rs", "a/b/c.rs"), ("././a//b/", "a/b"), ("a/./b/*", "a/b/*"), ("src\\x.rs::run", "src/x.rs::run")] {
        assert_eq!(raw.parse::<PathPattern>().unwrap().as_str(), want);
    }
    for bad in ["..", "../a", "a/../b", "a\\..\\b", "/etc", "C:\\x", "c:x", "", " ", ".", "./", "a\0b", "a/{b/c,d}", "a::"] {
        assert_eq!(bad.parse::<PathPattern>().unwrap_err().code(), "invalid_path", "{bad:?}");
    }
}

#[test]
fn path_patterns_overlap_when_they_can_name_one_file() {
    let overlap = |a: &str, b: &str| {
        let (a, b): (PathPattern, PathPattern) = (a.parse().unwrap(), b.parse().unwrap());
        assert_eq!(a.overlaps(&b), b.overlaps(&a), "{a} {b}");
        a.overlaps(&b)
    };
    for (a, b) in [
        ("a/b/c.rs", "a/b/c.rs"), ("a/b/*", "a/b/c.rs"), ("a/b/*", "a/b/c/d.rs"), ("a/b", "a/b/c.rs"), ("a/*/c.rs", "a/b/*"),
        ("**", "x"), ("**/*.rs", "src/a/b.rs"), ("**/*.rs", "src"), ("src/**/mod.rs", "src/mod.rs"), ("*.rs", "a*"),
        ("src/a?.rs", "src/ab.rs"), ("src/{a,b}.rs", "src/b.rs"), ("src/[ab].rs", "src/a.rs"), ("app/[id]/x", "app/[id]"),
        ("src/{a,b}.rs", "src/{b,c}.rs"), ("src/{a,x{b,c}}.rs", "src/XC.rs"), ("{a,b}/**", "B/x.rs"), ("src/[a-c]x.rs", "src/Bx.rs"), ("src/[!a].rs", "src/b.rs"),
        // 도구마다 달리 읽거나 다 풀기에 많은 것은 넓게 잡는다.
        ("src/{a}.rs", "src/z.rs"), ("src/{a,[bc]}.rs", "src/z.rs"), ("src/{1..3}.rs", "src/2.rs"), ("src/[[:alpha:]].rs", "src/a.rs"), ("{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}", "aaaaaz"),
        ("SRC/A.rs", "src/a.rs"), ("a.rs::run", "a.rs"), ("a.rs::run", "*.rs"), ("한글/*", "한글/파일.md"),
    ] {
        assert!(overlap(a, b), "{a} {b}");
    }
    for (a, b) in [
        ("a/b/c.rs", "a/b/d.rs"), ("a/b", "a/bc"), ("a/b/*", "a/c/d.rs"), ("*.rs", "a.md"), ("**/*.rs", "README.md"),
        ("**/*.rs", "**/*.md"), ("a.rs::run", "a.rs::stop"), ("src/a?.rs", "src/a.rs"),
        ("src/{a,b}.rs", "src/c.rs"), ("src/{a,b}.rs", "src/{c,d}.rs"), ("src/{a,x{b,c}}.rs", "src/xd.rs"), ("{a,b}/**", "c/x.rs"),
        ("src/[ab].rs", "src/c.rs"), ("src/[a-c].rs", "src/d.rs"), ("src/[!a].rs", "src/a.rs"), ("src/[!a].rs", "src/A.rs"), ("src/[ab].rs", "src/[cd].rs"),
    ] {
        assert!(!overlap(a, b), "{a} {b}");
    }
    let deep = vec!["**/*a*a*a*a*"; 40].join("/");
    overlap(&deep, &format!("{}/b", vec!["aaaaaaaaaaaaaaaa"; 40].join("/")));
}

/// 점이 든 이름은 확장자처럼 보여도, 저장소에 실제로 있는 디렉터리면 그 아래 파일을 모두 잡은 것이다.
#[test]
fn a_claimed_folder_with_a_dot_in_its_name_covers_its_files() {
    let (dir, mut store) = hub();
    for folder in ["pkg.v2/src", "conf.d"] {
        std::fs::create_dir_all(dir.path().join(folder)).unwrap();
    }
    std::fs::write(dir.path().join("README.md"), "").unwrap();
    for (folder, glob, clash) in [("pkg.v2", "**/*.rs", true), ("conf.d", "**/*.conf", true), ("README.md", "**/*.rs", false), ("absent.v2", "**/*.rs", false), ("absent.v2/**", "**/*.rs", true)] {
        for (held, wanted) in [(folder, glob), (glob, folder)] {
            let (first, second) = (issue(&mut store, "one", &[]), issue(&mut store, "two", &[]));
            let _ = store.claim(first, "alpha", &strings(&[held]), ClaimMode::Own).unwrap();
            assert_eq!(store.claim(second, "beta", &strings(&[wanted]), ClaimMode::Own).is_err(), clash, "{held} / {wanted}");
            let _ = store.claim(second, "beta", &strings(&[wanted]), ClaimMode::Read).unwrap();
            for id in [first, second] {
                let _ = store.release_claims(id, None).unwrap();
            }
        }
    }
}

#[test]
fn overlapping_claims_are_refused_whole_and_logged() {
    let (_dir, mut store) = hub();
    let (first, second) = (issue(&mut store, "one", &[]), issue(&mut store, "two", &[]));
    let held = store.claim(first, "alpha", &strings(&["src\\hub\\*"]), ClaimMode::Own).unwrap();
    assert_eq!(held[0].pattern.as_str(), "src/hub/*");

    let wanted = strings(&["docs/a.md", "./src/hub/store.rs"]);
    let error = store.claim(second, "beta", &wanted, ClaimMode::Own).unwrap_err();
    let HubError::ClaimConflict(conflict) = &error else { panic!("{error:?}") };
    assert_eq!(conflict.conflicting_issue_id, first);
    assert_eq!(conflict.conflicting_agent, "alpha");
    assert_eq!(conflict.conflicting_pattern.as_str(), "src/hub/*");
    assert_eq!(error.to_json()["conflict"]["conflicting_issue_id"], first.to_string());
    assert!(store.list_claims(Some(second), false).unwrap().is_empty(), "겹치지 않은 패턴도 잡지 않는다");
    let event = store.list_issue_events(second, 1).unwrap().remove(0);
    assert_eq!(event.kind, "claim.conflict");
    assert_eq!(event.payload["conflicting_pattern"], "src/hub/*");

    // 읽기와 같은 이슈의 재요청은 막지 않는다.
    store.claim(second, "beta", &wanted, ClaimMode::Read).unwrap();
    let again = store.claim(first, "alpha", &strings(&["src/hub/*", "src/hub/*"]), ClaimMode::Own).unwrap();
    assert_eq!(again, held);
    assert_eq!(store.claim(second, "b", &strings(&["../x"]), ClaimMode::Own).unwrap_err().code(), "invalid_path");

    assert_eq!(store.release_claims(first, Some("nobody")).unwrap(), 0);
    assert_eq!(store.release_claims(first, Some("alpha")).unwrap(), 1);
    store.claim(second, "beta", &wanted, ClaimMode::Own).unwrap();
    store.transition_issue(second, IssueStatus::Canceled, "beta").unwrap();
    assert!(store.list_claims(Some(second), true).unwrap().is_empty());
    assert_eq!(store.claim(second, "b", &strings(&["x"]), ClaimMode::Own).unwrap_err().code(), "invalid_input");
}

#[test]
fn needs_refuse_cycles_and_sort() {
    let (_dir, mut store) = hub();
    let a = issue(&mut store, "a", &[]);
    let b = issue(&mut store, "b", &[a]);
    let c = issue(&mut store, "c", &[a, b]);
    let needs = |needs: Vec<IssueId>| IssuePatch { needs: Some(needs), ..IssuePatch::default() };
    assert_eq!(store.update_issue(a, &needs(vec![a]), "x").unwrap_err(), HubError::CycleDetected { path: vec![a, a] });
    let error = store.update_issue(a, &needs(vec![c]), "x").unwrap_err();
    let HubError::CycleDetected { path } = &error else { panic!("{error:?}") };
    assert_eq!(path.first(), path.last());
    assert!(store.get_issue(a).unwrap().needs.is_empty());
    let missing = "HUB-99".parse().unwrap();
    assert_eq!(store.update_issue(a, &needs(vec![missing]), "x").unwrap_err().code(), "not_found");

    let graph = store.dependency_graph().unwrap();
    assert_eq!(graph.topological_order(), [a, b, c]);
    assert_eq!(graph.levels().len(), 3);
    assert_eq!(graph.dependents(a), [b, c]);
    let forest = graph.forest();
    assert_eq!((forest.len(), forest[0].id), (1, c));
    let under_b = &forest[0].needs[1];
    assert!(under_b.needs[0].repeated, "a 는 c 아래에서 이미 펼쳤다");
    assert_eq!(graph.tree(missing).unwrap_err().code(), "not_found");

    assert_eq!(store.delete_issue(a, "x").unwrap_err().code(), "invalid_input");
    store.set_parent(b, Some(a)).unwrap();
    assert_eq!(store.set_parent(a, Some(b)).unwrap_err().code(), "cycle_detected");
}

#[test]
fn immutable_nodes_cannot_be_changed_or_removed() {
    let (_dir, mut store) = hub();
    let (spec, issue) = (spec(&mut store), issue(&mut store, "work", &[]));
    let constraint = store.add_constraint(issue, "No retries", "It looped", "agent").unwrap();
    assert!(constraint.immutable);
    assert!(kinds(&store).contains(&"constraint.added".to_string()));
    let new = |kind: &str, immutable: bool| {
        serde_json::from_value::<NewNode>(
            json!({ "kind": kind, "title": "T", "body": "B", "specId": spec, "immutable": immutable }),
        )
        .unwrap()
    };
    let decision = store.add_node(&new("Decision", true)).unwrap();
    let edit = NodePatch { body: Some("changed".into()), ..NodePatch::default() };
    for id in [constraint.id, decision.id] {
        assert_eq!(store.update_node(id, &edit, "x").unwrap_err().code(), "immutable_node");
        assert_eq!(store.delete_node(id, "x").unwrap_err().code(), "immutable_node");
    }
    // 담은 쪽을 지워 함께 없애는 길도 막는다.
    assert_eq!(store.delete_spec(spec, "x").unwrap_err().code(), "immutable_node");
    assert_eq!(store.delete_issue(issue, "x").unwrap_err().code(), "immutable_node");
    assert_eq!(store.get_node(decision.id).unwrap(), decision);

    let open = store.add_node(&new("Decision", false)).unwrap();
    assert_eq!(store.update_node(open.id, &edit, "x").unwrap().body, "changed");
    store.delete_node(open.id, "x").unwrap();
    assert_eq!(store.get_node(open.id).unwrap_err().code(), "not_found");
    assert_eq!(store.list_issue_summaries(IssueFilter::default()).unwrap()[0].constraint_count, 1);
}

#[test]
fn generate_issues_twice_adds_nothing() {
    let (_dir, mut store) = hub();
    let spec = spec(&mut store);
    for (kind, title, checked) in [("Requirement", "R1", false), ("Requirement", "R2", false), ("Requirement", "R3", true), ("Goal", "G", false)] {
        let node = json!({ "kind": kind, "title": title, "body": "do", "specId": spec, "checked": checked, "priority": "p0" });
        store.add_node(&serde_json::from_value(node).unwrap()).unwrap();
    }
    let first = store.generate_issues(spec).unwrap();
    assert_eq!(first.created.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(), ["R1", "R2"]);
    assert!(first.created.iter().all(|i| i.status == IssueStatus::Todo && i.priority == IssuePriority::P0));
    let second = store.generate_issues(spec).unwrap();
    assert_eq!((second.created.len(), second.skipped), (0, 2));
    assert_eq!(store.list_issues(IssueFilter { spec_id: Some(spec), status: None }).unwrap().len(), 2);
    assert_eq!(store.list_specs().unwrap()[0].issue_count, 2);
}

#[test]
fn imports_and_their_comments_are_idempotent() {
    let (_dir, mut store) = hub();
    let new = ImportIssue {
        external_ref: "linear:EXT-1".into(),
        title: "old".into(),
        goal: String::new(),
        status: IssueStatus::Done,
        priority: IssuePriority::P2,
        assignee: String::new(),
        spec_id: None,
        created_at: Some("2026-01-02T03:04:05+09:00".into()),
        updated_at: None,
    };
    let (issue, fresh) = store.import_issue(&new).unwrap();
    assert!(fresh);
    assert_eq!(issue.created_at, "2026-01-01T18:04:05.000Z");
    assert_eq!(store.import_issue(&new).unwrap(), (issue.clone(), false));
    let comment = NewEvent {
        agent: "someone".into(),
        kind: "linear.comment".into(),
        summary: "hi".into(),
        issue_id: Some(issue.id),
        payload: json!({ "id": "c1", "body": "hi" }),
        ..NewEvent::default()
    };
    assert!(store.record_event_once(&comment).unwrap().is_some());
    assert!(store.record_event_once(&comment).unwrap().is_none());
}

#[test]
fn failed_artifact_write_leaves_no_row() {
    let (_dir, mut store) = hub();
    let new: NewArtifact =
        serde_json::from_value(json!({ "title": "page", "mimeType": "text/html", "sha256": "a".repeat(64), "sizeBytes": 3 })).unwrap();
    assert!(serde_json::from_value::<ArtifactMime>(json!("application/x-sh")).is_err());
    let failed = store.add_artifact(&new, |_| Err(std::io::Error::other("disk full").into()));
    assert_eq!(failed.unwrap_err().code(), "io_error");
    assert!(store.list_artifacts(None, None).unwrap().is_empty());
    let artifact = store.add_artifact(&new, |_| Ok(())).unwrap();
    assert_eq!(artifact.rel_path, "hub-artifacts/ART-1.html");
    assert!(store.artifact_path(&artifact).ends_with(".dotskills/hub-artifacts/ART-1.html"));
}

#[test]
fn threads_write_one_file_without_losing_anything() {
    const THREADS: usize = 8;
    const EACH: usize = 20;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("hub.sqlite");
    let start = Arc::new(Barrier::new(THREADS));
    let workers: Vec<_> = (0..THREADS)
        .map(|n| {
            let (path, start) = (path.clone(), start.clone());
            std::thread::spawn(move || {
                start.wait();
                // 파일을 만드는 일부터 겨룬다.
                let mut store = HubStore::open(path).unwrap();
                let ids: Vec<IssueId> = (0..EACH).map(|i| issue(&mut store, &format!("{n}-{i}"), &[])).collect();
                start.wait();
                store.claim(ids[0], &format!("agent-{n}"), &strings(&["src/shared/*"]), ClaimMode::Own).map(drop)
            })
        })
        .collect();
    let results: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(results.iter().flat_map(|r| r.as_ref().err()).all(|e| e.code() == "claim_conflict"));

    let store = HubStore::open(&path).unwrap();
    let mut ids: Vec<_> = store.list_issues(IssueFilter::default()).unwrap().into_iter().map(|i| i.id).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), THREADS * EACH);
    assert_eq!(store.list_claims(None, true).unwrap().len(), 1);
    assert_eq!(kinds(&store).iter().filter(|k| *k == "claim.conflict").count(), THREADS - 1);
}
