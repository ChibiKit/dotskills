// 뼈대: 스킬 DB 빌더. 규칙은 명세(.dualtrack/ds13a/spec.md)와 시험(engine/tests/store/db_*.rs)이 정한다.
use super::discover::SourceRoot;
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};

/// `PRAGMA user_version` 에 적는 스키마 버전. 표 모양을 바꾸면 올린다.
pub const SCHEMA_VERSION: i64 = 1;

#[derive(Debug, Clone, Default)]
pub struct BuildOptions {
    /// `skill-examples.json` 과 `state/spector/` 가 있는 도구 상태 폴더(보통 `~/.dotskills`). None 이면 둘 다 없는 것으로 본다.
    pub dotskills_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidSkill {
    /// SKILL.md 경로(`/` 구분).
    pub path: String,
    /// 사유 코드: `no-frontmatter` · `unclosed-frontmatter` · `bad-yaml` · `no-name` · `bad-name` · `not-utf8`.
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildWarning {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BuildStats {
    pub scanned: usize,
    pub total: usize,
    pub inserted: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub deleted: usize,
    pub skipped_invalid: usize,
    pub skipped_duplicate: usize,
    pub rebuilt_full: bool,
    pub invalid: Vec<InvalidSkill>,
    pub warnings: Vec<BuildWarning>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildError {
    /// `db-write` · `db-unreadable` · `db-busy` · `db-sqlite`.
    pub code: &'static str,
    pub message: String,
}

impl BuildError {
    pub fn code(&self) -> &'static str {
        self.code
    }
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for BuildError {}

use super::inputs::{example_data, examples, plugin_version, spector};
use rusqlite::{params, Connection};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, PartialEq, Eq)]
struct Row {
    name: String,
    desc: String,
    path: String,
    source: String,
    version: Option<String>,
    tree_hash: String,
    spector: Option<String>,
    category: Option<String>,
    examples: String,
    hosts: String,
}
type Candidate = ((u8, usize, String), Row, BTreeSet<String>);

fn lexical_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {},
            Component::ParentDir => {
                if matches!(result.components().next_back(), Some(Component::Normal(_))) {
                    result.pop();
                } else if !result.has_root() {
                    result.push("..");
                }
            }
            other => result.push(other.as_os_str()),
        }
    }
    result
}

fn err(code: &'static str, e: impl std::fmt::Display) -> BuildError {
    BuildError {
        code,
        message: e.to_string(),
    }
}
fn sql_err(e: rusqlite::Error) -> BuildError {
    let code = match &e {
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            ) =>
        {
            "db-busy"
        }
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt
            ) =>
        {
            "db-unreadable"
        }
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::CannotOpen
                    | rusqlite::ErrorCode::ReadOnly
                    | rusqlite::ErrorCode::SystemIoFailure
                    | rusqlite::ErrorCode::DiskFull
                    | rusqlite::ErrorCode::PermissionDenied
            ) =>
        {
            "db-write"
        }
        _ => "db-sqlite",
    };
    err(code, e)
}

fn collect_rows(
    sources: &[SourceRoot],
    opts: &BuildOptions,
    stats: &mut BuildStats,
) -> BTreeMap<String, Row> {
    use super::discover::SourceKind;
    let data = example_data(opts, stats);
    let mut candidates: BTreeMap<String, Candidate> = BTreeMap::new();
    for (index, root) in sources.iter().enumerate() {
        let priority = match root.kind {
            SourceKind::RepoActive => 0,
            SourceKind::HomeActive => 1,
            SourceKind::RepoArchive => 2,
            SourceKind::HomeArchive => 3,
            SourceKind::MarketplaceCache => 4,
        };
        for found in super::discover::discover(root) {
            stats.scanned += 1;
            let path = lexical_path(&found.path).to_string_lossy().replace('\\', "/");
            let parsed = super::inputs::read_skill(&found.path)
                .map_err(|_| "not-utf8")
                .and_then(|s| super::skillmd::parse_skill_md(&s));
            let skill = match parsed {
                Ok(v) => v,
                Err(reason) => {
                    stats.skipped_invalid += 1;
                    stats.invalid.push(InvalidSkill {
                        path,
                        reason: reason.into(),
                    });
                    continue;
                }
            };
            let dir = found.path.parent().unwrap();
            let hash = super::tree_hash::tree_hash(dir);
            let version = skill
                .version
                .or_else(|| plugin_version(dir, &root.path))
                .or(found.cache_version);
            let row = Row {
                examples: examples(data.as_ref(), &skill.name, &skill.desc),
                name: skill.name.clone(),
                desc: skill.desc,
                path: path.clone(),
                source: found.source,
                version,
                spector: spector(opts, &hash),
                tree_hash: hash,
                category: None,
                hosts: "[]".into(),
            };
            let key = (priority, index, path);
            let entry = candidates
                .entry(skill.name)
                .or_insert_with(|| (key.clone(), row.clone(), BTreeSet::new()));
            if entry.0 != key {
                stats.skipped_duplicate += 1;
                if key < entry.0 {
                    entry.0 = key;
                    entry.1 = row;
                }
            }
            if let Some(host) = &root.host {
                entry.2.insert(host.clone());
            }
        }
    }
    stats.invalid.sort_by(|a, b| a.path.cmp(&b.path));
    candidates
        .into_iter()
        .map(|(name, (_, mut row, hosts))| {
            row.hosts = serde_json::to_string(&hosts).unwrap();
            (name, row)
        })
        .collect()
}

fn load_rows(conn: &Connection) -> rusqlite::Result<BTreeMap<String, Row>> {
    let mut st = conn.prepare("SELECT name,\"desc\",path,source,version,tree_hash,spector,category,examples,hosts FROM skills ORDER BY name")?;
    let mapped = st.query_map([], |r| {
        Ok(Row {
            name: r.get(0)?,
            desc: r.get(1)?,
            path: r.get(2)?,
            source: r.get(3)?,
            version: r.get(4)?,
            tree_hash: r.get(5)?,
            spector: r.get(6)?,
            category: r.get(7)?,
            examples: r.get(8)?,
            hosts: r.get(9)?,
        })
    })?;
    let mut rows = BTreeMap::new();
    for row in mapped {
        let row = row?;
        rows.insert(row.name.clone(), row);
    }
    Ok(rows)
}

const SKILLS_SCHEMA: &str = "CREATE TABLE skills(name TEXT PRIMARY KEY CHECK(name IS NOT NULL), \"desc\" TEXT NOT NULL, path TEXT NOT NULL, source TEXT NOT NULL, version TEXT, tree_hash TEXT NOT NULL, spector TEXT, category TEXT, examples TEXT NOT NULL DEFAULT '[]', hosts TEXT NOT NULL DEFAULT '[]');";
const FTS_SCHEMA: &str = "CREATE VIRTUAL TABLE skills_fts USING fts5(name, \"desc\", examples, content='skills', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'); CREATE VIRTUAL TABLE skills_tri USING fts5(name, \"desc\", examples, content='skills', content_rowid='rowid', tokenize='trigram');";

fn fts_ok(conn: &Connection) -> bool {
    ["skills_fts", "skills_tri"].iter().all(|name| {
        conn.execute(
            &format!("INSERT INTO {name}({name}, rank) VALUES('integrity-check', 1)"),
            [],
        )
        .is_ok()
    })
}

fn rebuild_fts(conn: &Connection) -> Result<(), BuildError> {
    let rebuild = "INSERT INTO skills_fts(skills_fts) VALUES('rebuild'); INSERT INTO skills_tri(skills_tri) VALUES('rebuild');";
    if conn.execute_batch(rebuild).is_err() || !fts_ok(conn) {
        conn.execute_batch("DROP TABLE IF EXISTS skills_fts; DROP TABLE IF EXISTS skills_tri;")
            .map_err(sql_err)?;
        conn.execute_batch(FTS_SCHEMA).map_err(sql_err)?;
        conn.execute_batch(rebuild).map_err(sql_err)?;
        if !fts_ok(conn) {
            return Err(err("db-sqlite", "FTS integrity check failed"));
        }
    }
    Ok(())
}

fn owned(name: &str) -> bool {
    matches!(
        name,
        "skills"
            | "skills_fts"
            | "skills_tri"
            | "skills_fts_config"
            | "skills_fts_data"
            | "skills_fts_docsize"
            | "skills_fts_idx"
            | "skills_tri_config"
            | "skills_tri_data"
            | "skills_tri_docsize"
            | "skills_tri_idx"
    )
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn clean_foreign(conn: &Connection, stats: &mut BuildStats) -> Result<(), BuildError> {
    let mut stmt = conn
        .prepare("SELECT type,name,tbl_name,sql IS NOT NULL FROM sqlite_master ORDER BY type,name")
        .map_err(sql_err)?;
    let objects = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, bool>(3)?,
            ))
        })
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    drop(stmt);
    for (kind, name, _, _) in &objects {
        if kind == "table" && !owned(name) && !name.starts_with("sqlite_") {
            let mut refs = conn
                .prepare(&format!("PRAGMA foreign_key_list({})", quote(name)))
                .map_err(sql_err)?;
            let targets = refs
                .query_map([], |r| r.get::<_, String>(2))
                .map_err(sql_err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_err)?;
            if targets
                .iter()
                .any(|target| target.eq_ignore_ascii_case("skills"))
            {
                return Err(err("db-foreign-ref", name));
            }
        }
    }
    for (kind, name, table, explicit) in objects {
        if kind == "view" || kind == "trigger" || (kind == "index" && explicit && owned(&table)) {
            conn.execute_batch(&format!(
                "DROP {} {}",
                kind.to_ascii_uppercase(),
                quote(&name)
            ))
            .map_err(sql_err)?;
            stats.warnings.push(BuildWarning {
                code: "foreign-object-dropped".into(),
                message: name,
            });
        }
    }
    Ok(())
}

pub fn build(
    sources: &[SourceRoot],
    db: &Path,
    opts: &BuildOptions,
) -> Result<BuildStats, BuildError> {
    if db.is_dir() {
        return Err(err("db-write", "DB 경로가 폴더입니다"));
    }
    if let Some(parent) = db.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| err("db-write", e))?;
    }
    let mut stats = BuildStats::default();
    let mut rows = std::thread::scope(|scope| {
        std::thread::Builder::new()
            .stack_size(32 * 1024 * 1024)
            .spawn_scoped(scope, || collect_rows(sources, opts, &mut stats))
            .expect("입력 처리 스레드를 만들 수 없습니다")
            .join()
            .expect("입력 처리 스레드가 실패했습니다")
    });
    let claimed = super::inputs::claim_new_db(db).map_err(|e| err("db-write", e))?;
    let mut locked_empty = false;
    let result = (|| {
        let conn = Connection::open(db).map_err(sql_err)?;
        conn.busy_timeout(std::time::Duration::from_secs(1))
            .map_err(sql_err)?;
        conn.execute_batch("PRAGMA foreign_keys=OFF")
            .map_err(sql_err)?;
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .map_err(sql_err)?;
        if !mode.eq_ignore_ascii_case("delete") {
            let switched: String = conn
                .query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))
                .map_err(|e| err("db-journal", e))?;
            let wal = PathBuf::from(format!("{}-wal", db.display()));
            let shm = PathBuf::from(format!("{}-shm", db.display()));
            if !switched.eq_ignore_ascii_case("delete") || wal.exists() || shm.exists() {
                return Err(err("db-journal", "journal mode conversion failed"));
            }
        }
        conn.execute_batch("BEGIN IMMEDIATE").map_err(sql_err)?;
        locked_empty = db.metadata().map_err(|e| err("db-write", e))?.len() == 0;
        clean_foreign(&conn, &mut stats)?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(sql_err)?;
        let count: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE name IN ('skills','skills_fts','skills_tri','skills_fts_config','skills_fts_data','skills_fts_docsize','skills_fts_idx','skills_tri_config','skills_tri_data','skills_tri_docsize','skills_tri_idx') AND type='table'", [], |r| r.get(0)).map_err(sql_err)?;
        let mut full = version != SCHEMA_VERSION || count != 11;
        let old = if !full {
            match load_rows(&conn) {
                Ok(v) => v,
                Err(_) => {
                    full = true;
                    BTreeMap::new()
                }
            }
        } else {
            BTreeMap::new()
        };
        stats.rebuilt_full = full && claimed.is_none();
        for (name, row) in &mut rows {
            if let Some(previous) = old.get(name) {
                if previous.desc == row.desc {
                    row.category = previous.category.clone();
                }
                if previous == row {
                    stats.unchanged += 1;
                } else {
                    stats.updated += 1;
                }
            } else {
                stats.inserted += 1;
            }
        }
        stats.deleted = old.keys().filter(|name| !rows.contains_key(*name)).count();
        stats.total = rows.len();
        if !full && stats.inserted + stats.updated + stats.deleted == 0 {
            if fts_ok(&conn) {
                if stats
                    .warnings
                    .iter()
                    .any(|w| w.code == "foreign-object-dropped")
                {
                    conn.execute_batch("COMMIT").map_err(sql_err)?;
                } else {
                    conn.execute_batch("ROLLBACK").map_err(sql_err)?;
                }
            } else {
                rebuild_fts(&conn)?;
                conn.execute_batch("COMMIT").map_err(sql_err)?;
            }
            return Ok(stats);
        }
        if full {
            conn.execute_batch("DROP TABLE IF EXISTS skills_fts; DROP TABLE IF EXISTS skills_tri; DROP TABLE IF EXISTS skills;").map_err(sql_err)?;
            for table in [
                "skills_fts_config",
                "skills_fts_data",
                "skills_fts_docsize",
                "skills_fts_idx",
                "skills_tri_config",
                "skills_tri_data",
                "skills_tri_docsize",
                "skills_tri_idx",
            ] {
                conn.execute_batch(&format!("DROP TABLE IF EXISTS {}", quote(table)))
                    .map_err(sql_err)?;
            }
            conn.execute_batch(SKILLS_SCHEMA).map_err(sql_err)?;
            conn.execute_batch(FTS_SCHEMA).map_err(sql_err)?;
        } else {
            for name in old.keys().filter(|name| !rows.contains_key(*name)) {
                conn.execute("DELETE FROM skills WHERE name=?1", params![name])
                    .map_err(sql_err)?;
            }
        }
        for row in rows.values() {
            if old.get(&row.name) == Some(row) {
                continue;
            }
            conn.execute(
                "INSERT INTO skills VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(name) DO UPDATE SET \"desc\"=excluded.\"desc\",path=excluded.path,source=excluded.source,version=excluded.version,tree_hash=excluded.tree_hash,spector=excluded.spector,category=excluded.category,examples=excluded.examples,hosts=excluded.hosts",
                params![
                    row.name,
                    row.desc,
                    row.path,
                    row.source,
                    row.version,
                    row.tree_hash,
                    row.spector,
                    row.category,
                    row.examples,
                    row.hosts
                ],
            )
            .map_err(sql_err)?;
        }
        rebuild_fts(&conn)?;
        conn.execute_batch("PRAGMA user_version=1; COMMIT")
            .map_err(sql_err)?;
        Ok(stats)
    })();
    if result.as_ref().is_err_and(|e| e.code != "db-busy") && locked_empty {
        if let Some(path) = claimed.filter(|path| path.metadata().is_ok_and(|m| m.len() == 0)) {
            let _ = std::fs::remove_file(path);
        }
    }
    result
}

pub fn default_sources(home: &Path, repo: Option<&Path>) -> Vec<SourceRoot> {
    use super::discover::SourceKind::*;
    let mut sources = Vec::new();
    if let Some(repo) = repo {
        for (name, kind) in [
            ("skills", RepoActive),
            ("required-skills", RepoActive),
            ("plugins", RepoActive),
        ] {
            sources.push(SourceRoot {
                path: repo.join(name),
                kind,
                host: None,
            });
        }
    }
    for (suffix, kind) in [
        ("skills", HomeActive),
        ("skills-archive", HomeArchive),
        ("plugins/cache", MarketplaceCache),
    ] {
        for host in ["claude", "codex"] {
            sources.push(SourceRoot {
                path: home.join(format!(".{host}")).join(suffix),
                kind,
                host: Some(host.to_string()),
            });
        }
    }
    sources
}

/// `dotskills db build ...` 의 `build` 뒤 인자를 받아 종료 코드를 돌려준다.
pub fn run_build(args: &[OsString]) -> i32 {
    let usage = |reason: String| {
        let _ = writeln!(std::io::stderr().lock(), "error[usage]: {reason}");
        2
    };
    let mut home = None;
    let mut repo = None;
    let mut db = None;
    let mut json = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.to_str() {
            Some("--json") => json = true,
            Some("--home") => match iter.next() {
                Some(v) => home = Some(PathBuf::from(v)),
                None => return usage(format!("옵션 값 없음: {}", arg.to_string_lossy())),
            },
            Some("--repo") => match iter.next() {
                Some(v) => repo = Some(PathBuf::from(v)),
                None => return usage(format!("옵션 값 없음: {}", arg.to_string_lossy())),
            },
            Some("--db") => match iter.next() {
                Some(v) if !v.is_empty() => db = Some(PathBuf::from(v)),
                _ => return usage(format!("옵션 값 없음: {}", arg.to_string_lossy())),
            },
            _ => return usage(if arg.to_string_lossy().starts_with('-') { format!("알 수 없는 옵션: {}", arg.to_string_lossy()) } else { format!("위치 인자: {}", arg.to_string_lossy()) }),
        }
    }
    let home = match home
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        }) {
        Some(v) if v.is_dir() => v,
        Some(v) => return usage(format!("경로가 폴더가 아님: {}", v.display())),
        None => return usage("홈을 정할 수 없음: --home".into()),
    };
    if repo.as_ref().is_some_and(|v| !v.is_dir()) {
        return usage(format!("경로가 폴더가 아님: {}", repo.as_ref().unwrap().display()));
    }
    let Ok(home) = std::path::absolute(home).map(|p| lexical_path(&p)) else {
        return usage("홈 경로를 절대 경로로 변환할 수 없음".into());
    };
    let repo = match repo {
        Some(v) => match std::path::absolute(v).map(|p| lexical_path(&p)) {
            Ok(v) => Some(v),
            Err(_) => return usage("경로를 절대 경로로 변환할 수 없음".into()),
        },
        None => None,
    };
    let db = match std::path::absolute(db.unwrap_or_else(|| home.join(".dotskills/skills.db"))).map(|p| lexical_path(&p)) {
        Ok(v) => v,
        Err(_) => return usage("경로를 절대 경로로 변환할 수 없음".into()),
    };
    match build(
        &default_sources(&home, repo.as_deref()),
        &db,
        &BuildOptions {
            dotskills_dir: Some(home.join(".dotskills")),
        },
    ) {
        Err(e) => {
            let _ = writeln!(std::io::stderr().lock(), "error[{}]: {}", e.code, e.message);
            1
        }
        Ok(s) => {
            if json {
                let invalid: Vec<_> = s
                    .invalid
                    .iter()
                    .map(|i| serde_json::json!({"path":i.path,"reason":i.reason}))
                    .collect();
                let warnings: Vec<_> = s
                    .warnings
                    .iter()
                    .map(|w| serde_json::json!({"code":w.code,"message":w.message}))
                    .collect();
                let _ = writeln!(std::io::stdout().lock(),
                    "{}",
                    serde_json::json!({"scanned":s.scanned,"total":s.total,"inserted":s.inserted,"updated":s.updated,"unchanged":s.unchanged,"deleted":s.deleted,"skipped_invalid":s.skipped_invalid,"skipped_duplicate":s.skipped_duplicate,"rebuilt_full":s.rebuilt_full,"invalid":invalid,"warnings":warnings})
                );
            } else {
                let _ = writeln!(std::io::stdout().lock(),
                    "ok: 스킬 {}개 (추가 {}, 갱신 {}, 그대로 {}, 삭제 {}, 건너뜀 {})",
                    s.total, s.inserted, s.updated, s.unchanged, s.deleted, s.skipped_invalid
                );
                for i in s.invalid {
                    let _ = writeln!(std::io::stderr().lock(), "warning[skill-invalid]: {}: {}", i.path, i.reason);
                }
                for w in s.warnings {
                    let _ = writeln!(std::io::stderr().lock(), "warning[{}]: {}", w.code, w.message);
                }
            }
            0
        }
    }
}
