//! 허브 데이터베이스의 표 정의와 연결 설정.
use super::types::{HubError, HubResult};
use rusqlite::{Connection, ErrorCode, OptionalExtension, TransactionBehavior};
use std::time::{Duration, Instant};

pub const SCHEMA_VERSION: &str = "2";
/// `hub_fts_trigram` 이 없던 v2.0.0 의 판. 열 때 지금 판으로 올린다.
const BEFORE_TRIGRAM: &str = "1";
const BUSY: Duration = Duration::from_millis(15_000);

pub const DDL: &str = r#"
CREATE TABLE IF NOT EXISTS hub_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
); -- schema_version

-- Structured Spec containers (Human Notion-like page, backed by typed nodes — NO markdown sprawl!)
CREATE TABLE IF NOT EXISTS specs (
  id TEXT PRIMARY KEY,              -- e.g. 'SPEC-1'
  title TEXT NOT NULL,
  north_star TEXT NOT NULL,         -- 10% core intent
  status TEXT NOT NULL CHECK(status IN ('draft','review','approved','archived')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,         -- RFC3339 UTC
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spec_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id TEXT NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,      -- full typed spec+nodes JSON snapshot
  author TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- Blood-style Typed Nodes (Goal, Requirement, Invariant, AcceptanceCheck, NonGoal, Constraint, Decision)
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,              -- e.g. 'NODE-1'
  spec_id TEXT REFERENCES specs(id) ON DELETE CASCADE,
  issue_id TEXT REFERENCES issues(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('Goal','Requirement','Invariant','AcceptanceCheck','NonGoal','Constraint','Decision')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,               -- concise structured statement (not prose essay)
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('p0','p1','normal','low')),
  checked INTEGER NOT NULL DEFAULT 0, -- 0/1 for AcceptanceCheck
  immutable INTEGER NOT NULL DEFAULT 0, -- 1 for accumulated failure Constraint / locked Decision
  superseded INTEGER NOT NULL DEFAULT 0, -- 1 once a later decision replaced this rule
  superseded_by TEXT,               -- the spec or node that replaced it, e.g. 'SPEC-2' or 'NODE-9'
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Issues with Blood-style Explicit Effects & Proof-Carrying State Machine
CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,              -- e.g. 'HUB-1'
  spec_id TEXT REFERENCES specs(id) ON DELETE SET NULL,
  parent_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
  external_ref TEXT UNIQUE,         -- e.g. 'linear:EXT-123' for idempotent import-linear
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('Todo','InProgress','R1Review','R1Fix','R2Pass','Done','Canceled')),
  priority TEXT NOT NULL DEFAULT 'p1' CHECK(priority IN ('p0','p1','p2','p3')),
  assignee TEXT NOT NULL DEFAULT '',
  owns_json TEXT NOT NULL DEFAULT '[]',   -- JSON array of file/glob/symbol ownership patterns
  reads_json TEXT NOT NULL DEFAULT '[]',  -- JSON array of read-only boundary paths
  needs_json TEXT NOT NULL DEFAULT '[]',  -- JSON array of prerequisite issue IDs (DAG edges)
  fails_json TEXT NOT NULL DEFAULT '[]',  -- JSON array of explicit abort/stop conditions
  verify_cmd TEXT NOT NULL DEFAULT '',    -- concrete verification command
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Active File/Symbol Ownership Claims (Atomic conflict rejection at Rust/SQLite level)
CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  pattern TEXT NOT NULL,            -- normalized slash path or glob e.g. 'engine/src/hub/store.rs' or 'engine/src/hub/*'
  mode TEXT NOT NULL DEFAULT 'own' CHECK(mode IN ('own','read')),
  active INTEGER NOT NULL DEFAULT 1,
  claimed_at TEXT NOT NULL,
  released_at TEXT
);

-- Proof-Carrying Verification Stamps (Required for R1Review->R2Pass / Done transitions)
CREATE TABLE IF NOT EXISTS stamps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK(stage IN ('R1Pass','R1Fail','R2Pass','R2Fail','DoneProof')),
  commit_sha TEXT NOT NULL,
  test_cmd TEXT NOT NULL,
  test_summary TEXT NOT NULL,
  reviewer_model TEXT NOT NULL,
  author_model TEXT NOT NULL DEFAULT '',
  artifact_sha256 TEXT NOT NULL DEFAULT '',
  verdict TEXT NOT NULL CHECK(verdict IN ('pass','fail')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  brief_scope_hash TEXT             -- what was reviewed; NULL in stamps recorded before v2.1.0
);

-- Live Agent Event Stream (Drives SSE feed + audit trail)
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
  spec_id TEXT REFERENCES specs(id) ON DELETE SET NULL,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,               -- e.g. 'issue.created','issue.status','claim.acquired','claim.conflict','stamp.recorded','artifact.added','spec.updated','spec.approved','agent.log','constraint.added'
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

-- Attached UI/HTML/Image/Report Artifacts (Served via sandboxed iframe)
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,              -- e.g. 'ART-1'
  issue_id TEXT REFERENCES issues(id) ON DELETE CASCADE,
  spec_id TEXT REFERENCES specs(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  mime_type TEXT NOT NULL,          -- allowlist: text/html, image/png, image/jpeg, image/webp, image/svg+xml, application/json, text/plain, text/markdown
  rel_path TEXT NOT NULL,           -- stored safely under .dotskills/hub-artifacts/<id>.<ext> (NO path traversal!)
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Offline similarity index over specs and active nodes, kept in step by the triggers below
CREATE VIRTUAL TABLE IF NOT EXISTS hub_fts USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  spec_id UNINDEXED,
  kind UNINDEXED,
  title,
  body,
  tokenize='unicode61'
);
-- The same rows cut into three-character pieces, because Chinese, Japanese and Korean compounds have no spaces
CREATE VIRTUAL TABLE IF NOT EXISTS hub_fts_trigram USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  spec_id UNINDEXED,
  kind UNINDEXED,
  title,
  body,
  tokenize='trigram'
);
CREATE TABLE IF NOT EXISTS spec_conflicts (
  id TEXT PRIMARY KEY,              -- e.g. 'CONF-1'
  source_spec_id TEXT NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  source_node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  target_spec_id TEXT REFERENCES specs(id) ON DELETE SET NULL,
  target_node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('similar','rule_conflict','supersede_needed')),
  summary TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0.0,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
  resolution_action TEXT NOT NULL DEFAULT '' CHECK(resolution_action IN ('','supersede','keep-existing','amend')),
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TRIGGER IF NOT EXISTS specs_fts_insert AFTER INSERT ON specs BEGIN
  INSERT INTO hub_fts VALUES('spec',new.id,new.id,'',new.title,new.north_star);
END;
CREATE TRIGGER IF NOT EXISTS specs_fts_update AFTER UPDATE OF title,north_star ON specs BEGIN
  DELETE FROM hub_fts WHERE entity_type='spec' AND entity_id=old.id;
  INSERT INTO hub_fts VALUES('spec',new.id,new.id,'',new.title,new.north_star);
END;
CREATE TRIGGER IF NOT EXISTS specs_fts_delete AFTER DELETE ON specs BEGIN
  DELETE FROM hub_fts WHERE entity_type='spec' AND entity_id=old.id;
END;
CREATE TRIGGER IF NOT EXISTS nodes_fts_insert AFTER INSERT ON nodes BEGIN
  INSERT INTO hub_fts SELECT 'node',new.id,new.spec_id,new.kind,new.title,new.body WHERE new.superseded=0;
END;
CREATE TRIGGER IF NOT EXISTS nodes_fts_update AFTER UPDATE OF title,body,superseded ON nodes BEGIN
  DELETE FROM hub_fts WHERE entity_type='node' AND entity_id=old.id;
  INSERT INTO hub_fts SELECT 'node',new.id,new.spec_id,new.kind,new.title,new.body WHERE new.superseded=0;
END;
CREATE TRIGGER IF NOT EXISTS nodes_fts_delete AFTER DELETE ON nodes BEGIN
  DELETE FROM hub_fts WHERE entity_type='node' AND entity_id=old.id;
END;

CREATE TRIGGER IF NOT EXISTS specs_trigram_insert AFTER INSERT ON specs BEGIN
  INSERT INTO hub_fts_trigram VALUES('spec',new.id,new.id,'',new.title,new.north_star);
END;
CREATE TRIGGER IF NOT EXISTS specs_trigram_update AFTER UPDATE OF title,north_star ON specs BEGIN
  DELETE FROM hub_fts_trigram WHERE entity_type='spec' AND entity_id=old.id;
  INSERT INTO hub_fts_trigram VALUES('spec',new.id,new.id,'',new.title,new.north_star);
END;
CREATE TRIGGER IF NOT EXISTS specs_trigram_delete AFTER DELETE ON specs BEGIN
  DELETE FROM hub_fts_trigram WHERE entity_type='spec' AND entity_id=old.id;
END;
CREATE TRIGGER IF NOT EXISTS nodes_trigram_insert AFTER INSERT ON nodes BEGIN
  INSERT INTO hub_fts_trigram SELECT 'node',new.id,new.spec_id,new.kind,new.title,new.body WHERE new.superseded=0;
END;
CREATE TRIGGER IF NOT EXISTS nodes_trigram_update AFTER UPDATE OF title,body,superseded ON nodes BEGIN
  DELETE FROM hub_fts_trigram WHERE entity_type='node' AND entity_id=old.id;
  INSERT INTO hub_fts_trigram SELECT 'node',new.id,new.spec_id,new.kind,new.title,new.body WHERE new.superseded=0;
END;
CREATE TRIGGER IF NOT EXISTS nodes_trigram_delete AFTER DELETE ON nodes BEGIN
  DELETE FROM hub_fts_trigram WHERE entity_type='node' AND entity_id=old.id;
END;
"#;

/// 만들기 요청의 답(`replay`). 더하기만 하는 표라 판을 올리지 않고 열 때마다 확인한다. 옛 엔진은 이 표를 모른 채 그대로 쓴다.
pub(super) const IDEMPOTENCY: &str = "
CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  request TEXT NOT NULL,            -- SHA-256 of the path and the body
  answer_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
";

/// 자주 찾는 열과 외래 키의 색인. 표의 내용은 그대로이므로 판을 올리지 않고 열 때마다 확인한다. 옛 엔진도 그대로 쓴다.
const INDEXES: &str = "
CREATE INDEX IF NOT EXISTS events_issue ON events(issue_id);
CREATE INDEX IF NOT EXISTS events_spec ON events(spec_id);
CREATE INDEX IF NOT EXISTS issues_status ON issues(status);
CREATE INDEX IF NOT EXISTS issues_spec ON issues(spec_id);
CREATE INDEX IF NOT EXISTS issues_parent ON issues(parent_id);
CREATE INDEX IF NOT EXISTS stamps_issue ON stamps(issue_id);
";

/// 이미 있던 명세와 살아 있는 노드를 새 색인에 채운다. 원본 표는 읽기만 한다.
const BACKFILL_TRIGRAM: &str = "
DELETE FROM hub_fts_trigram;
INSERT INTO hub_fts_trigram SELECT 'spec',id,id,'',title,north_star FROM specs;
INSERT INTO hub_fts_trigram SELECT 'node',id,spec_id,kind,title,body FROM nodes WHERE superseded=0;
";

/// 연결마다 필요한 설정을 켜고, 처음 여는 파일이면 표를 만들고 옛 판이면 올린다. 모르는 판은 거절한다.
pub fn initialize(conn: &mut Connection) -> HubResult<()> {
    configure(conn)?;
    enable_wal(conn)?;
    if !is_current(conn)? {
        upgrade(conn)?;
    }
    conn.execute_batch(IDEMPOTENCY)?;
    // The preview outbox duplicated events. SSE replays the original transaction by seq.
    conn.execute_batch("DROP TRIGGER IF EXISTS enqueue_wakeup; DROP TABLE IF EXISTS event_deliveries;")?;
    conn.execute_batch(INDEXES)?;
    add_column(conn, "nodes", "superseded_by", ADD_SUPERSEDED_BY)?;
    add_column(conn, "stamps", "brief_scope_hash", "ALTER TABLE stamps ADD COLUMN brief_scope_hash TEXT")
}

/// 파일이 아니라 연결에 붙는 설정. 이미 준비된 파일에 연결을 더할 때는 이것만 한다.
pub(super) fn configure(conn: &Connection) -> HubResult<()> {
    conn.busy_timeout(BUSY)?;
    Ok(conn.execute_batch("PRAGMA foreign_keys=ON;")?)
}

/// 이 엔진의 판으로 준비된 파일인가.
pub(super) fn is_current(conn: &Connection) -> HubResult<bool> {
    Ok(version(conn)?.as_deref() == Some(SCHEMA_VERSION))
}

/// 표·채우기·버전을 한 트랜잭션에 넣어, 버전이 보이면 색인까지 모두 있다. 중간에 멈추면 옛 판 그대로 남는다.
fn upgrade(conn: &mut Connection) -> HubResult<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // 잠금을 기다리는 사이 다른 프로세스가 먼저 올렸을 수 있어 안에서 다시 읽는다.
    match version(&tx)?.as_deref() {
        Some(SCHEMA_VERSION) => return Ok(()),
        None => tx.execute_batch(DDL)?,
        Some(BEFORE_TRIGRAM) => {
            tx.execute_batch(DDL)?;
            tx.execute_batch(BACKFILL_TRIGRAM)?;
        }
        Some(found) => {
            return Err(HubError::Db {
                message: format!("unsupported hub schema_version {found:?}, expected {SCHEMA_VERSION}"),
            })
        }
    }
    let sql = "INSERT INTO hub_meta(key,value) VALUES('schema_version',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value";
    tx.execute(sql, [SCHEMA_VERSION])?;
    Ok(tx.commit()?)
}

/// 열을 더하고, 이미 대체된 규칙은 충돌 기록에서 값을 채운다.
const ADD_SUPERSEDED_BY: &str = "ALTER TABLE nodes ADD COLUMN superseded_by TEXT;
    UPDATE nodes SET superseded_by=(SELECT coalesce(source_node_id,source_spec_id) FROM spec_conflicts
    WHERE target_node_id=nodes.id AND resolution_action='supersede' ORDER BY resolved_at DESC LIMIT 1)
    WHERE superseded=1;";

/// 이 열이 없던 파일에 `sql` 로 열을 더한다. 옛 엔진은 이 열을 모른 채 그대로 쓴다.
fn add_column(conn: &mut Connection, table: &str, column: &str, sql: &str) -> HubResult<()> {
    let missing = |conn: &Connection| -> HubResult<bool> {
        let sql = "SELECT NOT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)";
        Ok(conn.query_row(sql, [table, column], |r| r.get(0))?)
    };
    if !missing(conn)? {
        return Ok(());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // 잠금을 기다리는 사이 다른 프로세스가 먼저 더했을 수 있다.
    if missing(&tx)? {
        tx.execute_batch(sql)?;
    }
    Ok(tx.commit()?)
}

fn version(conn: &Connection) -> HubResult<Option<String>> {
    let known: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='hub_meta')",
        [],
        |r| r.get(0),
    )?;
    if !known {
        return Ok(None);
    }
    Ok(conn.query_row("SELECT value FROM hub_meta WHERE key='schema_version'", [], |r| r.get(0)).optional()?)
}

/// 새 파일을 여럿이 동시에 WAL 로 바꾸면 busy_timeout 을 거치지 않고 BUSY 가 날 수 있어 직접 다시 시도한다.
fn enable_wal(conn: &Connection) -> HubResult<()> {
    let start = Instant::now();
    loop {
        match conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get::<_, String>(0)) {
            Ok(mode) if mode.eq_ignore_ascii_case("wal") => return Ok(()),
            Ok(mode) => return Err(HubError::Db { message: format!("WAL mode unavailable (journal_mode={mode})") }),
            Err(rusqlite::Error::SqliteFailure(e, _))
                if matches!(e.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) && start.elapsed() < BUSY =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => return Err(e.into()),
        }
    }
}
