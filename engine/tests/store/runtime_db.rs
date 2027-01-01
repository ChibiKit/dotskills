use dotskills::runtime_db::{RuntimeDb, UnixSeconds};
use rusqlite::Connection;
use std::{
    env, fs,
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, Instant},
};

fn scalar(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn crud_expiry_and_reclamation() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = RuntimeDb::open(dir.path()).unwrap();
    db.set("a", "k", "1", None).unwrap();
    db.set("a", "k", "2", None).unwrap();
    assert_eq!(db.get("a", "k").unwrap().as_deref(), Some("2"));
    assert_eq!(db.get("b", "k").unwrap(), None);
    assert_eq!(db.del("a", "k").unwrap(), 1);
    assert_eq!(db.get("a", "k").unwrap(), None);
    db.set("a", "k", &"x".repeat(500_000), Some(UnixSeconds(0)))
        .unwrap();
    db.receipt("s", "event", "k", "expired", Some(UnixSeconds(0)))
        .unwrap();
    assert!(!db.has_receipt("s", "event", "k").unwrap());
    assert!(db.list_receipts("s").unwrap().is_empty());
    db.receipt("s", "event", "k", "live", None).unwrap();
    assert_eq!(db.get("a", "k").unwrap(), None);
    assert_eq!(db.prune_expired().unwrap(), 2);
    let check = Connection::open(dir.path().join("runtime.db")).unwrap();
    assert_eq!(scalar(&check, "PRAGMA auto_vacuum"), 2);
    assert!(db.has_receipt("s", "event", "k").unwrap());
    let receipts = db.list_receipts("s").unwrap();
    assert_eq!(receipts.len(), 1);
    assert_eq!(receipts[0].payload, "live");
    assert!(receipts[0].expires_at.0 > chrono::Utc::now().timestamp());
    db.receipt("other", "event", "k", "keep", None).unwrap();
    assert_eq!(db.delete_session_receipts("s").unwrap(), 1);
    assert!(!db.has_receipt("s", "event", "k").unwrap());
    assert!(db.has_receipt("other", "event", "k").unwrap());
    let before = scalar(&check, "PRAGMA page_count");
    db.incremental_vacuum().unwrap();
    assert!(scalar(&check, "PRAGMA page_count") + 100 < before);
}

#[test]
fn rejects_redirected_directory_and_sidecar() {
    let dir = tempfile::tempdir().unwrap();
    let link = dir.path().join("link");
    #[cfg(windows)]
    assert!(Command::new("cmd")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&link)
        .arg(dir.path())
        .status()
        .unwrap()
        .success());
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.path(), &link).unwrap();
    assert!(RuntimeDb::open(&link).is_err());
    assert!(!dir.path().join("runtime.db").exists());
    fs::create_dir(dir.path().join("nested")).unwrap();
    RuntimeDb::open(&link.join("nested")).unwrap();
    fs::create_dir(dir.path().join("runtime.db-wal")).unwrap();
    assert!(RuntimeDb::open(dir.path()).is_err());
}

const WORKERS: usize = 30;
const ROUNDS: usize = 100;
fn wait_until(ready: impl Fn() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < Duration::from_secs(60));
        thread::sleep(Duration::from_millis(2));
    }
}

/// 엔진은 잠금을 3초만 기다리고 `BUSY` 를 돌려준다. 훅은 그래야 하지만, 여럿이 함께 쓰는 시험은 PC 가 바쁘면 그보다 오래 밀린다.
/// 그래서 시험은 `BUSY` 만 다시 해 본다. 끝내 안 되면 어느 작업이 얼마나 기다렸는지 알린다.
fn patiently<T>(what: &str, op: &mut dyn FnMut() -> rusqlite::Result<T>) -> T {
    let start = Instant::now();
    loop {
        match op() {
            Ok(out) => return out,
            Err(error) if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy) && start.elapsed() < Duration::from_secs(60) => {
                eprintln!("{what}: busy for {:?}, trying again", start.elapsed());
            }
            Err(error) => panic!("{what} failed after {:?}: {error:?}", start.elapsed()),
        }
    }
}

#[test]
fn a_lock_held_longer_than_the_budget_only_delays_a_patient_writer() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = RuntimeDb::open(dir.path()).unwrap();
    let path = dir.path().join("runtime.db");
    let (locked, ready) = std::sync::mpsc::channel();
    let holder = thread::spawn(move || {
        let mut lock = Connection::open(path).unwrap();
        let _tx = lock.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
        locked.send(()).unwrap();
        thread::sleep(Duration::from_secs(5));
    });
    ready.recv().unwrap();
    let error = db.set("n", "k", "v", None).unwrap_err();
    assert_eq!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy), "엔진은 오래 기다리지 않는다");
    patiently("set", &mut || db.set("n", "k", "v", None));
    assert_eq!(db.get("n", "k").unwrap().as_deref(), Some("v"));
    holder.join().unwrap();
}

#[test]
fn writer() {
    let Some(root) = env::var_os("RUNTIME_TEST_ROOT") else {
        return;
    };
    let dir = PathBuf::from(root);
    let id = env::var("RUNTIME_TEST_ID").unwrap();
    fs::write(dir.join(format!("ready-{id}")), []).unwrap();
    wait_until(|| dir.join("go").exists());
    let mut db = (env::var_os("RUNTIME_REOPEN").is_none()).then(|| patiently(&format!("worker {id} open"), &mut || RuntimeDb::open(&dir)));
    let mut times = Vec::new();
    for n in 0..ROUNDS {
        let key = n.to_string();
        let value = format!("{id}/{key}");
        let mut measure = |name: &str, op: &mut dyn FnMut() -> rusqlite::Result<()>| {
            let start = Instant::now();
            patiently(&format!("worker {id} round {n} {name}"), op);
            times.push(start.elapsed().as_nanos() as u64);
        };
        let Some(db) = db.as_mut() else {
            measure("open and get", &mut || {
                assert_eq!(RuntimeDb::open(&dir)?.get("n", "k")?.as_deref(), Some("saved"));
                Ok(())
            });
            continue;
        };
        measure("set", &mut || db.set(&id, &key, &value, None));
        measure("get", &mut || db.get(&id, &key).map(|found| assert_eq!(found.unwrap(), value)));
        measure("receipt", &mut || db.receipt(&id, "event", &key, &value, None));
        measure("set expired", &mut || db.set(&id, "expired", "x", Some(UnixSeconds(0))));
        measure("prune", &mut || db.prune_expired().map(drop));
    }
    fs::write(
        dir.join(format!("times-{id}")),
        serde_json::to_vec(&times).unwrap(),
    )
    .unwrap();
}

#[test]
fn concurrent_processes() {
    load(false);
}

#[test]
fn concurrent_hook_reads() {
    load(true);
}

fn load(reopen: bool) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    if reopen {
        RuntimeDb::open(root)
            .unwrap()
            .set("n", "k", "saved", None)
            .unwrap();
    }
    let children: Vec<_> = (0..WORKERS)
        .map(|id| {
            let mut cmd = Command::new(env::current_exe().unwrap());
            if reopen {
                cmd.env("RUNTIME_REOPEN", "1");
            }
            cmd.args(["--exact", "runtime_db::writer", "--quiet", "--nocapture"])
                .env("RUNTIME_TEST_ROOT", root)
                .env("RUNTIME_TEST_ID", id.to_string())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    wait_until(|| (0..WORKERS).all(|id| root.join(format!("ready-{id}")).exists()));
    let start = Instant::now();
    fs::write(root.join("go"), []).unwrap();
    let outputs: Vec<_> = children
        .into_iter()
        .map(|child| child.wait_with_output().unwrap())
        .collect();
    let elapsed = start.elapsed().as_secs_f64();

    let busy: usize = outputs.iter().map(|output| String::from_utf8_lossy(&output.stderr).matches(": busy for ").count()).sum();
    for output in outputs {
        let stderr = String::from_utf8_lossy(&output.stderr);

        assert!(
            output.status.success(),
            "{stderr} {}",
            String::from_utf8_lossy(&output.stdout)
        );
    }
    let mut times = Vec::new();
    for id in 0..WORKERS {
        times.extend(
            serde_json::from_slice::<Vec<u64>>(
                &fs::read(root.join(format!("times-{id}"))).unwrap(),
            )
            .unwrap(),
        );
    }
    times.sort_unstable();

    assert_eq!(times.len(), WORKERS * ROUNDS * if reopen { 1 } else { 5 });
    let path = root.join("runtime.db");
    let db = Connection::open(&path).unwrap();
    let pragma = |sql: &str| db.query_row(sql, [], |r| r.get::<_, String>(0)).unwrap();
    let integrity = pragma("PRAGMA integrity_check");
    assert_eq!(integrity, "ok");
    assert_eq!(pragma("PRAGMA journal_mode"), "wal");
    let store = RuntimeDb::open(root).unwrap();
    if !reopen {
        assert_eq!(
            scalar(&db, "SELECT count(*) FROM kv_state"),
            (WORKERS * ROUNDS) as i64
        );
        for id in 0..WORKERS {
            let ns = id.to_string();
            let receipts = store.list_receipts(&ns).unwrap();
            assert_eq!(receipts.len(), ROUNDS);
            for (n, receipt) in receipts.iter().enumerate() {
                let key = n.to_string();
                let expected = format!("{id}/{n}");
                assert_eq!(store.get(&ns, &key).unwrap().unwrap(), expected);
                assert_eq!(receipt.kind, "event");
                assert_eq!(receipt.key, key);
                assert_eq!(receipt.payload, expected);
            }
        }
    }
    let ms = |i: usize| times[i] as f64 / 1e6;
    let ops = times.len();
    println!(
        "workers={WORKERS} ops={ops} reopen={reopen} BUSY={busy} integrity_check={integrity} ops/s={:.0} p50={:.4} p95={:.4} max={:.4} ms db={} KiB",
        ops as f64 / elapsed,
        ms(ops / 2),
        ms(ops * 95 / 100),
        ms(ops - 1),
        path.metadata().unwrap().len() / 1024
    );
}

#[test]
fn size_budget_rejects_growth_without_losing_live_data() {
    let dir = tempfile::tempdir().unwrap();
    let run = |value: &str| {
        Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .env("DOTSKILLS_RUNTIME_MAX_DB_BYTES", "32768")
            .arg("runtime")
            .arg(dir.path())
            .args(["set", "ns", "key", value])
            .output()
            .unwrap()
    };
    assert!(run("saved").status.success());
    let failed = run(&"x".repeat(24000));
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("full"));
    let db = RuntimeDb::open(dir.path()).unwrap();
    assert_eq!(db.get("ns", "key").unwrap().as_deref(), Some("saved"));
}

#[test]
fn open_under_writer() {
    let dir = tempfile::tempdir().unwrap();
    RuntimeDb::open(dir.path())
        .unwrap()
        .set("n", "k", "saved", None)
        .unwrap();
    let mut lock = Connection::open(dir.path().join("runtime.db")).unwrap();
    let _tx = lock
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let read = || {
        let start = Instant::now();
        let db = RuntimeDb::open(dir.path()).unwrap();
        assert_eq!(db.get("n", "k").unwrap().as_deref(), Some("saved"));
        (start.elapsed(), db)
    };
    // One slow try out of five is allowed. Two are a regression.
    let prompt = |tries: &[Duration; 5]| {
        let limit = Duration::from_millis(100);
        tries.iter().filter(|elapsed| **elapsed < limit).count() >= 4
    };
    let [fast, slow] = [1, 150].map(Duration::from_millis);
    assert!(prompt(&[fast, fast, slow, fast, fast]));
    assert!(!prompt(&[fast, slow, fast, slow, fast]));
    assert!(!prompt(&[slow, slow, fast, slow, slow]));
    // Other tests in this crate stall the disk for a while. Before each try, wait until a database nobody locks opens quickly; after 20 seconds measure anyway.
    let idle = tempfile::tempdir().unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    let settle = || {
        let mut quiet = 0;
        while quiet < 3 && Instant::now() < deadline {
            let start = Instant::now();
            RuntimeDb::open(idle.path()).unwrap().get("n", "k").unwrap();
            quiet = if start.elapsed() < Duration::from_millis(20) { quiet + 1 } else { 0 };
        }
    };
    let reads: [(Duration, RuntimeDb); 5] = std::array::from_fn(|_| {
        settle();
        read()
    });
    let elapsed = reads.each_ref().map(|(elapsed, _)| *elapsed);
    println!("open + get under writer {elapsed:?}");
    assert!(prompt(&elapsed), "{elapsed:?}");
    let [(_, mut writer), ..] = reads;
    let start = Instant::now();
    let err = writer.set("n", "k", "blocked", None).unwrap_err();
    assert_eq!(
        err.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy)
    );
    println!("blocked write {:?}", start.elapsed());
    assert!(start.elapsed() < Duration::from_secs(4));
}

#[test]
fn invalid_databases_are_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runtime.db");
    fs::write(&path, b"invalid database").unwrap();
    let err = RuntimeDb::open(dir.path()).err().unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"invalid database");
    assert!(err.to_string().contains("corrupt"), "{err}");
}

#[test]
fn incompatible_vacuum() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runtime.db");
    Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA auto_vacuum=NONE; CREATE TABLE existing(i)")
        .unwrap();
    let err = RuntimeDb::open(dir.path()).err().unwrap();
    assert!(err.to_string().contains("auto_vacuum"), "{err}");
}

#[test]
fn full_reclaims_expired() {
    let dir = tempfile::tempdir().unwrap();
    let run = |key: &str, expiry: &str| {
        let output = Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .env("DOTSKILLS_RUNTIME_MAX_DB_BYTES", "49152")
            .arg("runtime")
            .arg(dir.path())
            .args(["set", "n", key, &"x".repeat(18000), expiry])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run("old", "0");
    run("new", "4102444800");
    let mut db = RuntimeDb::open(dir.path()).unwrap();
    assert_eq!(db.get("n", "new").unwrap().unwrap().len(), 18000);
    assert_eq!(db.prune_expired().unwrap(), 0);
}

#[test]
fn receipt_cli() {
    let dir = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .arg("runtime")
            .arg(dir.path())
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    run(&["receipt", "s", "kind", "k", "payload"]);
    assert_eq!(run(&["has-receipt", "s", "kind", "k"]), "true");
    let list: serde_json::Value = serde_json::from_str(&run(&["list-receipts", "s"])).unwrap();
    assert_eq!(list[0]["payload"], "payload");
    assert_eq!(run(&["delete-session-receipts", "s"]), "1");
    assert_eq!(run(&["list-receipts", "s"]), "[]");
}

#[test]
fn full_legacy_store_can_migrate_and_prune() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runtime.db");
    RuntimeDb::open(dir.path()).unwrap();
    // Only the legacy fixture bypasses the API, which now always writes a TTL.
    Connection::open(&path)
        .unwrap()
        .execute_batch(
            "PRAGMA user_version=0;
         WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1000)
         INSERT INTO receipts(session_id,kind,item_key,payload,created_at)
         SELECT 's','event','k','old',0 FROM seq;
         INSERT INTO receipts(session_id,kind,item_key,payload) VALUES('s','event','k','live');",
        )
        .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_dotskills"))
        .env(
            "DOTSKILLS_RUNTIME_MAX_DB_BYTES",
            path.metadata().unwrap().len().to_string(),
        )
        .arg("runtime")
        .arg(dir.path())
        .arg("prune")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), "1000");
    let db = RuntimeDb::open(dir.path()).unwrap();
    assert!(db.has_receipt("s", "event", "k").unwrap());
    let rows = db.list_receipts("s").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].payload, "live");
}
