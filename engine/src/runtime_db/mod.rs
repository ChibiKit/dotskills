//! One runtime.db per existing, user-owned state directory. Times are Unix seconds.
use rusqlite::{
    params, Connection, Error, ErrorCode, OpenFlags, OptionalExtension, Result, TransactionBehavior,
};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    time::{Duration, Instant},
};

mod cli;
pub use cli::run;

const CURRENT_VERSION: i32 = 1;
const RECEIPT_TTL: i64 = 7 * 24 * 60 * 60;

#[derive(serde::Serialize)]
pub struct Receipt {
    pub kind: String,
    pub key: String,
    pub payload: String,
    pub expires_at: UnixSeconds,
}

#[derive(Clone, Copy, serde::Serialize)]
pub struct UnixSeconds(pub i64);

pub struct RuntimeDb(Connection);

// Match the local context store's default budget. Never evict live receipts.
fn max_bytes() -> Result<u64> {
    match std::env::var("DOTSKILLS_RUNTIME_MAX_DB_BYTES") {
        Ok(raw) => raw
            .parse()
            .map_err(|_| Error::InvalidParameterName("DOTSKILLS_RUNTIME_MAX_DB_BYTES".into())),
        Err(std::env::VarError::NotPresent) => Ok(20 * 1024 * 1024),
        Err(std::env::VarError::NotUnicode(_)) => Err(Error::InvalidQuery),
    }
}

fn checked_path(dir: &Path) -> Result<PathBuf> {
    if dir.components().any(|c| c == Component::ParentDir) {
        return Err(Error::InvalidPath(dir.into()));
    }
    let root = std::path::absolute(dir).map_err(|_| Error::InvalidPath(dir.into()))?;
    let check = |path: &Path, directory: bool| {
        let meta = loop {
            match fs::symlink_metadata(path) {
                Ok(m) => break m,
                Err(e) if !directory && e.kind() == io::ErrorKind::NotFound => return Ok(()),
                // Windows can deny metadata access while SQLite deletes a sidecar.
                #[cfg(windows)]
                Err(e)
                    if !directory
                        && !path.ends_with("runtime.db")
                        && e.kind() == io::ErrorKind::PermissionDenied
                        && DEADLINE.get().is_some_and(|end| Instant::now() < end) =>
                {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err(_) => return Err(Error::InvalidPath(path.into())),
            }
        };
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes()
                & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
                != 0
            {
                return Err(Error::InvalidPath(path.into()));
            }
        }
        if (directory && meta.is_dir()) || (!directory && meta.is_file()) {
            Ok(())
        } else {
            Err(Error::InvalidPath(path.into()))
        }
    };
    check(&root, true)?;
    let root = fs::canonicalize(&root).map_err(|_| Error::InvalidPath(root))?;
    for name in [
        "runtime.db",
        "runtime.db-wal",
        "runtime.db-shm",
        "runtime.db-journal",
    ] {
        check(&root.join(name), false)?;
    }
    Ok(root.join("runtime.db"))
}

fn configuration_error(message: &str) -> Error {
    Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
        Some(message.into()),
    )
}

const LOCK_BUDGET: Duration = Duration::from_secs(3);
thread_local! {
    static DEADLINE: std::cell::Cell<Option<Instant>> = const { std::cell::Cell::new(None) };
}

// A CLI invocation and a full-disk recovery each share one lock budget.
fn with_budget<T>(op: impl FnOnce() -> T) -> T {
    if DEADLINE.get().is_some() {
        return op();
    }
    DEADLINE.set(Some(Instant::now() + LOCK_BUDGET));
    let result = op();
    DEADLINE.set(None);
    result
}

// SQLite's default backoff reaches 100 ms, starving waiters behind short writes.
// The callback runs synchronously on the calling thread and restarts at attempt zero.
fn wait_for_lock(attempt: i32) -> bool {
    thread_local! { static START: std::cell::Cell<Instant> = std::cell::Cell::new(Instant::now()); }
    if attempt == 0 {
        START.set(Instant::now());
    }
    if Instant::now() >= DEADLINE.get().unwrap_or_else(|| START.get() + LOCK_BUDGET) {
        return false;
    }
    std::thread::sleep(Duration::from_millis(2));
    true
}

impl RuntimeDb {
    pub fn open(dir: &Path) -> Result<Self> {
        with_budget(|| loop {
            match Self::connect(dir) {
                // A concurrent WAL transition can return BUSY without invoking SQLite's handler.
                Err(e)
                    if e.sqlite_error_code() == Some(ErrorCode::DatabaseBusy)
                        && DEADLINE.get().is_some_and(|end| Instant::now() < end) =>
                {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(Error::SqliteFailure(code, _))
                    if matches!(
                        code.code,
                        ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase
                    ) =>
                {
                    return Err(Error::SqliteFailure(
                        code,
                        Some("runtime.db is corrupt or not a SQLite database".into()),
                    ));
                }
                result => {
                    let db = result?;
                    db.0.busy_handler(Some(wait_for_lock))?;
                    return Ok(db);
                }
            }
        })
    }

    /// 닫을 때 WAL 을 본문에 옮기고 지우는 일을 하지 않는다. 훅은 호출마다 프로세스가 새로 떠서, 그대로 두면 부를 때마다 옮기고 다시 만든다.
    /// 옮기는 일은 WAL 이 1,000쪽을 넘긴 커밋과, 이것을 부르지 않은 연결이 닫힐 때 한다.
    pub fn keep_wal(self) -> Result<Self> {
        self.0.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        Ok(self)
    }

    fn connect(dir: &Path) -> Result<Self> {
        let path = checked_path(dir)?;
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW;
        let db = Connection::open_with_flags(path, flags)?;
        db.busy_timeout(Duration::from_millis(50))?;
        let budget = max_bytes()?;
        let version: i32 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if !(0..=CURRENT_VERSION).contains(&version) {
            return Err(configuration_error("unsupported runtime.db user_version"));
        }
        let mut mode: String = db.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
        if version == 0 && db.pragma_query_value(None, "page_count", |r| r.get::<_, i64>(0))? == 0 {
            db.execute_batch("PRAGMA auto_vacuum=INCREMENTAL;")?;
        }
        if db.pragma_query_value(None, "auto_vacuum", |r| r.get::<_, i32>(0))? != 2 {
            return Err(configuration_error(
                "runtime.db requires auto_vacuum=INCREMENTAL",
            ));
        }
        if mode != "wal" {
            mode = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
            if mode != "wal" {
                return Err(configuration_error("runtime.db requires journal_mode=WAL"));
            }
        }
        let page_size: u64 = db.pragma_query_value(None, "page_size", |r| r.get(0))?;
        let pages = budget / page_size;
        if pages == 0 || pages > u64::from(u32::MAX - 1) {
            return Err(Error::InvalidParameterName(
                "DOTSKILLS_RUNTIME_MAX_DB_BYTES".into(),
            ));
        }
        db.pragma_update_and_check(None, "max_page_count", pages, |r| r.get::<_, u64>(0))?;
        db.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;")?;
        let mut store = Self(db);
        if version == CURRENT_VERSION {
            return Ok(store);
        }
        store.write(|tx| {
            if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i32>(0))? != 0 {
                return Ok(());
            }
            tx.execute_batch("
            CREATE TABLE IF NOT EXISTS kv_state(
                namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
                expires_at INTEGER, updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
                PRIMARY KEY(namespace,key)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS receipts(
                session_id TEXT NOT NULL, kind TEXT NOT NULL, item_key TEXT NOT NULL,
                payload TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()), expires_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS kv_expiry ON kv_state(expires_at) WHERE expires_at IS NOT NULL;
            CREATE INDEX IF NOT EXISTS receipt_expiry ON receipts(expires_at) WHERE expires_at IS NOT NULL;
        ")?;
            tx.pragma_update(None, "user_version", CURRENT_VERSION)
        })?;
        Ok(store)
    }

    fn write<T>(&mut self, f: impl Fn(&Connection) -> Result<T>) -> Result<T> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = f(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    fn insert<T>(&mut self, f: impl Fn(&Connection) -> Result<T>) -> Result<T> {
        with_budget(|| match self.write(&f) {
            Err(e) if e.sqlite_error_code() == Some(ErrorCode::DiskFull) => {
                self.prune_expired()?;
                self.incremental_vacuum()?;
                self.write(f)
            }
            result => result,
        })
    }

    pub fn set(
        &mut self,
        ns: &str,
        key: &str,
        value: &str,
        expiry: Option<UnixSeconds>,
    ) -> Result<()> {
        self.insert(|tx| tx.execute("INSERT INTO kv_state(namespace,key,value,expires_at) VALUES(?,?,?,?)
            ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at,updated_at=unixepoch()",
            params![ns,key,value,expiry.map(|t| t.0)]).map(|_| ()))
    }

    pub fn get(&self, ns: &str, key: &str) -> Result<Option<String>> {
        self.0.query_row("SELECT value FROM kv_state WHERE namespace=? AND key=? AND (expires_at IS NULL OR expires_at>unixepoch())",
            [ns,key], |row| row.get(0)).optional()
    }

    /// 살아 있는 값을 `f` 의 답으로 바꾸고(`None` 이면 지우고) 앞의 값을 돌려준다. 읽기와 쓰기가 한 트랜잭션이라 함께 온 호출이 서로 덮지 않는다.
    pub fn update(
        &mut self,
        ns: &str,
        key: &str,
        expiry: Option<UnixSeconds>,
        f: impl Fn(Option<&str>) -> Option<String>,
    ) -> Result<Option<String>> {
        let step = |tx: &Connection| {
            let old: Option<String> = tx.query_row("SELECT value FROM kv_state WHERE namespace=? AND key=? AND (expires_at IS NULL OR expires_at>unixepoch())",
                [ns,key], |row| row.get(0)).optional()?;
            match f(old.as_deref()) {
                Some(value) => tx.execute("INSERT INTO kv_state(namespace,key,value,expires_at) VALUES(?,?,?,?)
                    ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at,updated_at=unixepoch()",
                    params![ns,key,value,expiry.map(|t| t.0)])?,
                None => tx.execute("DELETE FROM kv_state WHERE namespace=? AND key=?", [ns, key])?,
            };
            Ok(old)
        };
        self.insert(step)
    }

    pub fn del(&mut self, ns: &str, key: &str) -> Result<usize> {
        self.write(|tx| {
            tx.execute(
                "DELETE FROM kv_state WHERE namespace=? AND key=?",
                [ns, key],
            )
        })
    }

    pub fn receipt(
        &mut self,
        session: &str,
        kind: &str,
        key: &str,
        payload: &str,
        expiry: Option<UnixSeconds>,
    ) -> Result<()> {
        self.insert(|tx| tx.execute("INSERT INTO receipts(session_id,kind,item_key,payload,expires_at) VALUES(?,?,?,?,coalesce(?,unixepoch()+?))",
            params![session,kind,key,payload,expiry.map(|t| t.0),RECEIPT_TTL]).map(|_| ()))
    }

    // Legacy NULL expiries are resolved on read. Backfilling the expiry index can
    // itself exceed max_page_count and prevent an already-full store from opening.
    pub fn has_receipt(&self, session: &str, kind: &str, key: &str) -> Result<bool> {
        self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM receipts WHERE session_id=? AND kind=?
             AND item_key=? AND coalesce(expires_at,created_at+?)>unixepoch())",
            params![session, kind, key, RECEIPT_TTL],
            |r| r.get(0),
        )
    }

    pub fn list_receipts(&self, session: &str) -> Result<Vec<Receipt>> {
        let mut stmt = self.0.prepare(
            "SELECT kind,item_key,payload,coalesce(expires_at,created_at+?1) FROM receipts
             WHERE session_id=?2 AND coalesce(expires_at,created_at+?1)>unixepoch() ORDER BY rowid",
        )?;
        let rows = stmt.query_map(params![RECEIPT_TTL, session], |r| {
            Ok(Receipt {
                kind: r.get(0)?,
                key: r.get(1)?,
                payload: r.get(2)?,
                expires_at: UnixSeconds(r.get(3)?),
            })
        })?;
        rows.collect()
    }

    pub fn delete_session_receipts(&mut self, session: &str) -> Result<usize> {
        self.write(|tx| tx.execute("DELETE FROM receipts WHERE session_id=?", [session]))
    }

    pub fn prune_expired(&mut self) -> Result<usize> {
        self.write(|tx| {
            let n = tx.execute("DELETE FROM kv_state WHERE expires_at<=unixepoch()", [])?;
            Ok(n + tx.execute(
                "DELETE FROM receipts WHERE expires_at<=unixepoch()
                 OR (expires_at IS NULL AND created_at<=unixepoch()-?)",
                [RECEIPT_TTL],
            )?)
        })
    }

    pub fn incremental_vacuum(&mut self) -> Result<()> {
        self.write(|tx| {
            // SQLite returns one row per page released. Step through the entire batch.
            let mut stmt = tx.prepare("PRAGMA incremental_vacuum(256)")?;
            let mut pages = stmt.query([])?;
            while pages.next()?.is_some() {}
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_settings_and_rollback() -> Result<()> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = RuntimeDb::open(dir.path())?;
        for (name, expected) in [("foreign_keys", 1), ("synchronous", 1)] {
            let value: i64 = db.0.pragma_query_value(None, name, |r| r.get(0))?;
            assert_eq!(value, expected);
        }
        db.set("ns", "key", "saved", None)?;
        let failure: Result<()> = db.write(|tx| {
            tx.execute("DELETE FROM kv_state", [])?;
            Err(Error::InvalidQuery)
        });
        assert!(failure.is_err());
        assert_eq!(db.get("ns", "key")?.as_deref(), Some("saved"));
        Ok(())
    }
}
