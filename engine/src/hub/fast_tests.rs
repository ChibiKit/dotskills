use super::{
    delta_brief, pregate, recall, scheduler,
    store::{HubStore, NewIssue},
    types::*,
};
use std::time::Instant;

#[test]
fn fast_paths() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut s = HubStore::open_root(root).unwrap();
    let mut make = |path: &str, needs: Vec<IssueId>| {
        s.create_issue(&NewIssue {
            title: "searchable".into(),
            goal: "test".repeat(500),
            owns: vec![path.into()],
            needs,
            ..Default::default()
        })
        .unwrap()
    };
    let earlier = make("src/lib.rs", vec![]);
    let first = make("src/**", vec![]);
    make("other", vec![first.id]);
    assert_eq!(scheduler::next(&mut s, None, false, None).unwrap().unwrap().id, earlier.id);
    let t = Instant::now();
    let claimed = scheduler::next(&mut s, None, true, Some("bot")).unwrap().unwrap();
    eprintln!("claim {:?}", t.elapsed());
    assert_eq!(claimed.id, first.id);
    assert!(scheduler::next(&mut s, None, true, Some("other")).unwrap().is_none());
    std::fs::write(
        root.join("JOURNAL.md"),
        "## searchable\nsearchable\n## searchable\n## searchable",
    )
    .unwrap();
    let t = Instant::now();
    let hits = recall::search(&s, root, "searchable", 3).unwrap();
    eprintln!("recall {:?}", t.elapsed());
    assert_eq!(hits.len(), 3);
    let brief = delta_brief::build(&s, root, first.id, Some(0), true).unwrap();
    let full = s
        .brief(
            super::brief::BriefTarget::Issue(first.id),
            &Default::default(),
            super::brief::BriefFormat::Json,
        )
        .unwrap();
    eprintln!("delta {} full {}", brief.to_string().len(), full.len());
    assert!(brief.to_string().len() < full.len());
    assert!(brief.to_string().len() < 1600);
    let cursor = brief["cursor"].as_i64().unwrap();
    let next = delta_brief::build(&s, root, first.id, Some(cursor), false).unwrap();
    assert_eq!(next["spec_prefix"], brief["spec_prefix"]);
    assert!(next["events"].as_array().unwrap().is_empty());
    assert!(!pregate::valid_head("abc"));
    assert!(pregate::check(&first, "other.rs", "").is_err());
    assert!(pregate::check(&first, "src/lib.rs", "-----BEGIN PRIVATE KEY-----").is_err());
}
#[test]
fn claim_race_and_replay() {
    use super::store::NewStamp;
    let dir = tempfile::tempdir().unwrap();
    let mut s = HubStore::open_root(dir.path()).unwrap();
    let first = s
        .create_issue(&NewIssue {
            title: "first".into(),
            owns: vec!["src/**".into()],
            ..Default::default()
        })
        .unwrap();
    let child = s
        .create_issue(&NewIssue {
            title: "child".into(),
            needs: vec![first.id],
            owns: vec!["docs/**".into()],
            ..Default::default()
        })
        .unwrap();
    let start = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let race = |agent: &str| {
            let mut db = HubStore::open_root(dir.path()).unwrap();
            start.wait();
            scheduler::next(&mut db, None, true, Some(agent)).unwrap().is_some()
        };
        let a = scope.spawn(move || race("a"));
        let b = scope.spawn(move || race("b"));
        assert_ne!(a.join().unwrap(), b.join().unwrap());
    });
    assert_eq!(s.list_claims(None, true).unwrap().len(), 1);
    s.transition_issue(first.id, IssueStatus::R1Review, "bot").unwrap();
    s.add_stamp(
        first.id,
        &NewStamp {
            stage: StampStage::R2Pass,
            commit_sha: "a".repeat(40),
            test_cmd: "test".into(),
            test_summary: "pass".into(),
            reviewer_model: "review".into(),
            author_model: "author".into(),
            artifact_sha256: String::new(),
            verdict: StampVerdict::Pass,
            notes: String::new(),
        },
    )
    .unwrap();
    s.transition_issue(first.id, IssueStatus::R2Pass, "bot").unwrap();
    drop(s);
    let mut s = HubStore::open_root(dir.path()).unwrap();
    let ready: IssueId = s
        .conn
        .query_row(
            "SELECT json_extract(payload_json,'$.unblocked[0]') FROM event_deliveries",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ready, child.id);
    assert_eq!(scheduler::next(&mut s, None, true, None).unwrap().unwrap().id, child.id);
}

#[test]
fn git_pregate() {
    use std::{fs, process::Command};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let git = |args: &[&str]| {
        assert!(Command::new("git")
            .current_dir(root)
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "commit.gpgsign=false"
            ])
            .args(args)
            .output()
            .unwrap()
            .status
            .success())
    };
    git(&["init"]);
    git(&["commit", "--allow-empty", "-m", "base"]);
    fs::write(root.join("src.txt"), "safe").unwrap();
    git(&["add", "."]);
    git(&["commit", "-m", "change"]);
    let db = tempfile::tempdir().unwrap();
    let mut s = HubStore::open_root(db.path()).unwrap();
    let mut issue = s
        .create_issue(&NewIssue {
            title: "test".into(),
            owns: vec!["src.txt".into()],
            verify_cmd: "exit 0".into(),
            ..Default::default()
        })
        .unwrap();
    let t = Instant::now();
    assert_eq!(pregate::run(root, &issue, None).unwrap()["LEAK_COUNT"], 0);
    eprintln!("git gate {:?}", t.elapsed());
    std::fs::create_dir(root.join(".dotskills")).unwrap();
    std::fs::write(
        root.join(".dotskills/hub.config.json"),
        r#"{"verifyCmd":{"*.txt":"exit 0"}}"#,
    )
    .unwrap();
    git(&["add", "."]);
    git(&["commit", "-m", "configure"]);
    std::fs::write(root.join("src.txt"), "safe again").unwrap();
    git(&["commit", "-am", "verify fallback"]);
    issue.verify_cmd.clear();
    assert!(pregate::run(root, &issue, None).is_ok());
    issue.verify_cmd = "exit 1".into();
    assert!(pregate::run(root, &issue, None)
        .unwrap_err()
        .to_string()
        .contains("VERIFY_FAILED"));
    fs::write(root.join("src.txt"), "-----BEGIN PRIVATE KEY-----").unwrap();
    git(&["commit", "-am", "leak fixture"]);
    assert!(pregate::run(root, &issue, None)
        .unwrap_err()
        .to_string()
        .contains("SECRET_LEAK"));
    issue.owns.clear();
    assert!(pregate::run(root, &issue, None)
        .unwrap_err()
        .to_string()
        .contains("OWNS_VIOLATION"));
}

#[test]
fn warm_latency() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = HubStore::open_root(dir.path()).unwrap();
    let tx = s.conn.transaction().unwrap();
    for i in 1..=344 {
        tx.execute("INSERT INTO issues(id,title,goal,status,created_at,updated_at,owns_json) VALUES('HUB-'||?1,'work','goal',CASE WHEN ?1<=48 THEN 'Todo' WHEN ?1<=95 THEN 'InProgress' ELSE 'Done' END,'','',json_array('src'||?1||'/**'))",[i]).unwrap();
        if (49..=95).contains(&i) {
            tx.execute("INSERT INTO claims(issue_id,pattern,agent,mode,claimed_at) VALUES('HUB-'||?1,'src'||?1||'/**','worker','own','')",[i]).unwrap();
        }
    }
    tx.commit().unwrap();
    let db = dir.path().join("memory.db");
    let dm = rusqlite::Connection::open(&db).unwrap();
    dm.execute_batch(
        "CREATE TABLE decisions(text,status);CREATE TABLE corrections(text,status);
        CREATE TABLE failures(text);
        INSERT INTO decisions VALUES('retired','superseded');
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<371)
        INSERT INTO failures SELECT 'memory document '||i FROM n;",
    )
    .unwrap();
    drop(dm);
    s.conn
        .execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<400)
        INSERT INTO events(agent,kind,summary,created_at) SELECT 'bot','spec.updated','event document '||i,'' FROM n;
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<6)
        INSERT INTO nodes(id,kind,title,body,created_by,created_at,updated_at)
        SELECT 'NODE-'||i,'Constraint','rule document '||i,'body','bot','','' FROM n;",
        )
        .unwrap();
    let journal = (0..7)
        .map(|i| format!("journal document {i}"))
        .collect::<Vec<_>>()
        .join("\n## ");
    std::fs::write(dir.path().join("JOURNAL.md"), journal).unwrap();
    let search =
        |s: &HubStore, query: &str| recall::search_with_memory(s, dir.path(), query, 3, Some(db.clone())).unwrap();
    for (term, source) in [
        ("memory", "dm:failure"),
        ("rule", "hub:Constraint"),
        ("journal", "journal"),
        ("event", "hub:spec.updated"),
    ] {
        assert_eq!(search(&s, term)[0]["source"], source);
    }
    assert!(search(&s, "retired").is_empty());
    let mut claim = vec![];
    let mut recall = vec![];
    for _ in 0..30 {
        let t = Instant::now();
        assert!(scheduler::next(&mut s, None, true, Some("bot")).unwrap().is_some());
        claim.push(t.elapsed());
        let t = Instant::now();
        assert_eq!(search(&s, "document").len(), 3);
        recall.push(t.elapsed());
    }
    for (label, mut times) in [("next", claim), ("bm25", recall)] {
        times.sort();
        eprintln!("{label} p50 {:?} p95 {:?}", times[14], times[28]);
    }
}
