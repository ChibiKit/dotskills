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
    assert_eq!(
        scheduler::next(&mut s, None, false, None).unwrap().unwrap().id,
        earlier.id
    );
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
    s.conn.execute_batch("CREATE TABLE IF NOT EXISTS event_deliveries(event_seq INTEGER PRIMARY KEY,payload_json TEXT);
        CREATE TRIGGER IF NOT EXISTS enqueue_wakeup AFTER INSERT ON events BEGIN INSERT INTO event_deliveries VALUES(new.seq,new.payload_json); END;").unwrap();
    drop(s);
    let mut s = HubStore::open_root(dir.path()).unwrap();
    let last = s.latest_event_seq().unwrap();
    let events = s.events_since(last - 1, 10).unwrap();
    assert_eq!(events[0].payload["unblocked"][0], child.id.to_string());
    assert!(s.events_since(last, 10).unwrap().is_empty());
    assert!(!s.conn.table_exists(None, "event_deliveries").unwrap());
    assert_eq!(scheduler::next(&mut s, None, true, None).unwrap().unwrap().id, child.id);
}

#[test]
fn git_pregate() {
    use std::fs;
    let (dir, mut issue) = fixture();
    let root = dir.path();
    let git = |args: &[&str]| repo_git(root, args);
    change(root, "src.txt", "safe");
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
    let base = repo_git(root, &["rev-parse", "HEAD"]);
    std::fs::write(root.join("src.txt"), "safe again").unwrap();
    git(&["commit", "-am", "verify fallback"]);
    issue.verify_cmd.clear();
    assert!(pregate::run(root, &issue, Some(&base)).is_ok());
    issue.verify_cmd = "exit 1".into();
    assert!(pregate::run(root, &issue, Some(&base))
        .unwrap_err()
        .to_string()
        .contains("VERIFY_FAILED"));
    fs::write(root.join("src.txt"), "-----BEGIN PRIVATE KEY-----").unwrap();
    git(&["commit", "-am", "leak fixture"]);
    assert!(pregate::run(root, &issue, Some(&base))
        .unwrap_err()
        .to_string()
        .contains("SECRET_LEAK"));
    issue.owns.clear();
    assert!(pregate::run(root, &issue, Some(&base))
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

fn fixture() -> (tempfile::TempDir, Issue) {
    let dir = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let issue = HubStore::open_root(db.path())
        .unwrap()
        .create_issue(&NewIssue {
            title: "fixture".into(),
            owns: vec!["src.txt".into()],
            verify_cmd: "exit 0".into(),
            ..Default::default()
        })
        .unwrap();
    repo_git(dir.path(), &["init", "-b", "main"]);
    repo_git(dir.path(), &["commit", "--allow-empty", "-m", "base"]);
    repo_git(dir.path(), &["checkout", "-b", "feature"]);
    (dir, issue)
}

fn repo_git(root: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}");
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

fn change(root: &std::path::Path, name: &str, body: impl AsRef<[u8]>) {
    std::fs::write(root.join(name), body).unwrap();
    repo_git(root, &["add", "."]);
    repo_git(root, &["commit", "-m", "change"]);
}

#[test]
fn h1_quoted_exit() {
    let (dir, mut issue) = fixture();
    change(dir.path(), "src.txt", "ok");
    issue.verify_cmd = r#"node -e "process.exit(1)""#.into();
    assert!(pregate::run(dir.path(), &issue, None)
        .unwrap_err()
        .to_string()
        .contains("VERIFY_FAILED"));
    issue.verify_cmd = r#"node -e "const a = 1""#.into();
    assert!(pregate::run(dir.path(), &issue, None).is_ok());
}

#[test]
fn h2_commit_range() {
    let (dir, mut issue) = fixture();
    let root = dir.path();
    let base = repo_git(root, &["rev-parse", "main"]);
    change(root, "outside.txt", "first");
    change(root, "src.txt", "second");
    assert!(pregate::run(root, &issue, None)
        .unwrap_err()
        .to_string()
        .contains("OWNS_VIOLATION"));
    issue.owns.push("outside.txt".parse().unwrap());
    let result = pregate::run(root, &issue, None).unwrap();
    assert_eq!(result["base"], base);
    assert_eq!(result["commitCount"], 2);
    change(root, "src.txt", format!("xoxb-{}", "a1".repeat(14)));
    change(root, "src.txt", "second");
    assert!(pregate::run(root, &issue, Some(&base))
        .unwrap_err()
        .to_string()
        .contains("SECRET_LEAK"));
    repo_git(root, &["checkout", "main"]);
    change(root, "src.txt", "divergent");
    let sibling = repo_git(root, &["rev-parse", "HEAD"]);
    repo_git(root, &["checkout", "feature"]);
    assert!(pregate::run(root, &issue, Some(&sibling))
        .unwrap_err()
        .to_string()
        .contains("BASE_INVALID"));
}

#[test]
fn h3_secret_literals() {
    let (_, issue) = fixture();
    let value = "hunter2".repeat(2);
    let leaks = [
        format!(r#"DB_PASSWORD="{value}""#),
        format!("PASSWORD={value}"),
        format!("DB_PASSWORD={value}"),
        format!("password: {value}"),
        format!(r#"{{"client_secret": "{value}"}}"#),
        format!(r#"{{"access_token": "{value}"}}"#),
        format!("redis://:{value}@host"),
        format!(r#"{{"password": "{}"}}"#, "hunter2".repeat(2)),
        ["postgres://", "u:pa55word99", "@h/db"].concat(),
        format!("xoxb-{}", "a1".repeat(14)),
        ["E:", "/dev/private/x"].concat(),
        format!("AIza{}", "a".repeat(35)),
        format!("eyJ{0}.eyJ{0}.{0}", "x".repeat(15)),
    ];
    let missed = leaks
        .iter()
        .enumerate()
        .filter(|(_, v)| pregate::check(&issue, "src.txt", v).is_ok())
        .map(|(i, _)| i)
        .collect::<Vec<_>>();
    assert!(missed.is_empty(), "{missed:?}");
}

#[test]
fn h3_normal_identifiers() {
    let (_, issue) = fixture();
    for text in [
        "let token = generate_token();",
        "token: CancellationToken,",
        r#"DB_PASSWORD="$DB_PASSWORD_FROM_ENV""#,
        "https://example.com/home/page",
    ] {
        pregate::check(&issue, "src.txt", text).unwrap();
    }
}

#[test]
fn m1_claim_patterns() {
    let (_, mut issue) = fixture();
    for p in ["src", "src/a.txt::foo", "src/{a,b}.txt"] {
        issue.owns = vec![p.parse().unwrap()];
        pregate::check(&issue, "src/a.txt", "").unwrap();
        assert!(pregate::check(&issue, "src2/a.txt", "").is_err());
    }
}

#[test]
fn l2_unsupported_daemon() {
    let result = super::cli::run_cli_with_serve(&["serve".into(), "--daemon".into()], |_| Ok(String::new()));
    assert!(result.unwrap_err().contains("unknown_option"));
}

#[test]
fn l3_verifier_changes_tree() {
    let (dir, mut issue) = fixture();
    change(dir.path(), "src.txt", "ok");
    issue.verify_cmd = "echo changed > other.txt".into();
    assert!(pregate::run(dir.path(), &issue, None)
        .unwrap_err()
        .to_string()
        .contains("DIRTY"));
    std::fs::remove_file(dir.path().join("other.txt")).unwrap();
    issue.verify_cmd="git -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit --allow-empty -m changed".into();
    assert!(pregate::run(dir.path(), &issue, None)
        .unwrap_err()
        .to_string()
        .contains("HEAD_CHANGED"));
}

#[test]
fn l4_binary() {
    let (dir, issue) = fixture();
    change(dir.path(), "src.txt", b"a\0b");
    assert!(pregate::run(dir.path(), &issue, None)
        .unwrap_err()
        .to_string()
        .contains("BINARY_FILE"));
}

#[test]
fn h2_root_commit_warns() {
    let (dir, issue) = fixture();
    let root = dir.path();
    repo_git(root, &["checkout", "--orphan", "single"]);
    change(root, "src.txt", "first");
    repo_git(root, &["branch", "-D", "main", "feature"]);
    let result = pregate::run(root, &issue, None).unwrap();
    assert!(result["warning"].is_string());
    assert_eq!(result["commitCount"], 1);
}

/// `tests/privacy-gate.test.mjs` 도 같은 줄을 본다.
#[test]
fn h3_dollar_signs_and_code_expressions() {
    let (_, issue) = fixture();
    let leaks = |line: &str| pregate::check(&issue, "src.txt", line).is_err();
    for value in ["pa$sw0rd99", "$tr0ng-Passw0rd", "hunter2hunter2$", "$MY_PASS-hunter2", "${MY_PASS}hunter2"] {
        assert!(leaks(&format!(r#"password="{value}""#)), "{value}");
        assert!(leaks(&format!("password='{value}'")), "{value}");
    }
    for value in ["$MY_PASS", "$MY_LONG_PASSWORD", "${MY_PASS}", "${MY_LONG_PASSWORD}", "$env:MY_PASSWORD", ""] {
        assert!(!leaks(&format!(r#"password="{value}""#)), "{value}");
        assert!(!leaks(&format!("password='{value}'")), "{value}");
    }
    for line in [
        "token: Vec<u8>,",
        "const token = sha256(input)",
        "password: config2.password,",
        "pub token: Option<Vec<u8>>,",
        "token: Uint8Array,",
        "token: NonZeroU64,",
        "let secret = base64::decode(raw2)?",
        "token = hmac_sha256(",
        "password=config2.auth.password)",
        "secret: crypto.createHash2(input).digest(),",
    ] {
        assert!(!leaks(line), "{line}");
    }
    let word = "hunter2";
    for value in [
        word.repeat(2),
        [word, word].join("."),
        ["abc123", "def456,"].join("."),
        format!("{word}{word}(x)"),
        ["pa55", "word<9>"].concat(),
    ] {
        assert!(leaks(&format!("password={value}")), "{value}");
        assert!(leaks(&format!("token: {value}")), "{value}");
    }
}

#[test]
fn recall_reads_a_decision_memory_without_status() {
    let dir = tempfile::tempdir().unwrap();
    let s = HubStore::open_root(dir.path()).unwrap();
    for (name, decisions, corrections, expected) in [
        ("old", "text", "text", 3),
        ("mixed", "text,status", "text", 2),
        ("new", "text,status", "text,status", 1),
    ] {
        let db = dir.path().join(name);
        let dm = rusqlite::Connection::open(&db).unwrap();
        dm.execute_batch(&format!(
            "CREATE TABLE decisions({decisions});CREATE TABLE corrections({corrections});CREATE TABLE failures(text);
            INSERT INTO failures VALUES('sccache failure');"
        ))
        .unwrap();
        for (table, columns) in [("decisions", decisions), ("corrections", corrections)] {
            let values = if columns.contains("status") { "'sccache retired','superseded'" } else { "'sccache kept'" };
            dm.execute_batch(&format!("INSERT INTO {table} VALUES({values})")).unwrap();
        }
        drop(dm);
        let hits = recall::search_with_memory(&s, dir.path(), "sccache", 3, Some(db)).unwrap();
        assert_eq!(hits.len(), expected, "{name}: {hits:?}");
    }
}
