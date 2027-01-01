// ds13a(빌더)·ds13b(질의·내보내기) 계약 시험 공용 도구. 계약의 일부라서 구현 과제가 고칠 수 없다.
#![allow(dead_code)]

use dotskills::db::{self, BuildError, BuildOptions, BuildStats, SourceRoot};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

pub fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/corpus")
}

pub fn golden(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(name);
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display())))
        .expect("golden is valid JSON")
}

/// 시험마다 따로 쓰는 빈 작업 폴더(E: 의 target 아래, tag 로 구분).
pub fn sandbox(tag: &str) -> PathBuf {
    // 여러 시험 파일이 한 프로세스에서 돌아 꼬리표만으로는 겹칠 수 있다.
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("ds13-{}-{}-{}", tag, std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).expect("create sandbox");
    crate::scratch::remove_later(&d);
    d
}

pub fn to_slash(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

pub fn write(path: &Path, text: &str) {
    write_bytes(path, text.as_bytes());
}

pub fn write_bytes(path: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(path.parent().expect("has parent")).expect("mkdir");
    std::fs::write(path, bytes).expect("write file");
}

pub fn skill_text(name: &str, desc: &str) -> String {
    format!("---\nname: {name}\ndescription: {desc}\n---\n\n# {name}\n")
}

/// `<dir>/<rel>/SKILL.md` 를 쓴다.
pub fn put_skill(dir: &Path, rel: &str, name: &str, desc: &str) {
    write(&dir.join(rel).join("SKILL.md"), &skill_text(name, desc));
}

pub fn copy_tree(src: &Path, dst: &Path) {
    std::fs::create_dir_all(dst).expect("mkdir dst");
    for e in std::fs::read_dir(src).expect("read_dir") {
        let e = e.expect("entry");
        let to = dst.join(e.file_name());
        if e.file_type().expect("type").is_dir() {
            copy_tree(&e.path(), &to);
        } else {
            std::fs::copy(e.path(), &to).expect("copy file");
        }
    }
}

/// 작업 폴더 하나: `home`(가짜 HOME), `repo`(가짜 저장소), `db`(홈·저장소 바깥의 DB 경로).
pub struct Work {
    pub root: PathBuf,
    pub home: PathBuf,
    pub repo: PathBuf,
    pub db: PathBuf,
}

impl Work {
    /// 합성 코퍼스를 복사한 작업 폴더.
    pub fn corpus(tag: &str) -> Work {
        let w = Work::empty(tag);
        copy_tree(&corpus_dir().join("home"), &w.home);
        copy_tree(&corpus_dir().join("repo"), &w.repo);
        w
    }

    /// 빈 홈·빈 저장소.
    pub fn empty(tag: &str) -> Work {
        let root = sandbox(tag);
        let w = Work { home: root.join("home"), repo: root.join("repo"), db: root.join("out").join("skills.db"), root };
        std::fs::create_dir_all(&w.home).unwrap();
        std::fs::create_dir_all(&w.repo).unwrap();
        w
    }

    pub fn dot(&self) -> PathBuf {
        self.home.join(".dotskills")
    }

    /// `<dotskills_dir>/usage.db` — 빌더가 열지도 만들지도 않는 파일(설계 5.11 라).
    pub fn usage_db(&self) -> PathBuf {
        self.dot().join("usage.db")
    }

    pub fn sources(&self) -> Vec<SourceRoot> {
        db::default_sources(&self.home, Some(&self.repo))
    }

    pub fn opts(&self) -> BuildOptions {
        BuildOptions { dotskills_dir: Some(self.dot()) }
    }

    pub fn try_build(&self) -> Result<BuildStats, BuildError> {
        db::build(&self.sources(), &self.db, &self.opts())
    }

    pub fn build(&self) -> BuildStats {
        self.try_build().expect("build succeeds")
    }

    /// 코퍼스 안 경로를 이 작업 폴더의 SKILL.md 경로(`/` 구분)로.
    pub fn skill_md(&self, rel_dir: &str) -> String {
        format!("{}/{}/SKILL.md", to_slash(&self.root), rel_dir)
    }
}

pub fn open_ro(dbp: &Path) -> Connection {
    Connection::open_with_flags(dbp, OpenFlags::SQLITE_OPEN_READ_ONLY).expect("open db read-only")
}

pub fn open_rw(dbp: &Path) -> Connection {
    Connection::open(dbp).expect("open db read-write")
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub name: String,
    pub desc: String,
    pub path: String,
    pub source: String,
    pub version: Option<String>,
    pub tree_hash: String,
    pub spector: Option<String>,
    pub category: Option<String>,
    pub examples: String,
    pub hosts: String,
}

pub fn rows(dbp: &Path) -> Vec<Row> {
    let c = open_ro(dbp);
    let mut st = c
        .prepare("SELECT name, \"desc\", path, source, version, tree_hash, spector, category, examples, hosts FROM skills ORDER BY name")
        .expect("prepare");
    st.query_map([], |r| {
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
    })
    .expect("query")
    .map(|r| r.expect("row"))
    .collect()
}

pub fn row(dbp: &Path, name: &str) -> Row {
    rows(dbp).into_iter().find(|r| r.name == name).unwrap_or_else(|| panic!("no row {name}"))
}

pub fn find_row(dbp: &Path, name: &str) -> Option<Row> {
    rows(dbp).into_iter().find(|r| r.name == name)
}

pub fn names(dbp: &Path) -> Vec<String> {
    rows(dbp).into_iter().map(|r| r.name).collect()
}

pub fn user_version(dbp: &Path) -> i64 {
    open_ro(dbp).query_row("PRAGMA user_version", [], |r| r.get(0)).expect("user_version")
}

/// "DB 내용"의 정의(결정성 비교용): user_version + 개체 목록(종류·이름, 내부 `sqlite_` 제외, 정렬) + `skills` 전 열을 이름순으로.
/// rowid·파일 바이트·FTS 내부 조각은 비교하지 않는다. 사용자 표가 있으면 개체 목록에 그 이름이 들어가므로,
/// 사용자 개체가 섞인 DB 를 신규 DB 와 견줄 때는 `owned_dump` 를 쓴다.
pub fn dump(dbp: &Path) -> String {
    let c = open_ro(dbp);
    let mut s = format!("user_version={}\n", user_version(dbp));
    let mut st = c
        .prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
        .unwrap();
    for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).unwrap() {
        let (t, n) = r.unwrap();
        s.push_str(&format!("{t} {n}\n"));
    }
    for r in rows(dbp) {
        s.push_str(&format!("{r:?}\n"));
    }
    s
}

/// `dump` 와 같되 개체 목록은 빌더 소유 개체만 센다(사용자 표·뷰·트리거·인덱스는 뺀다).
pub fn owned_dump(dbp: &Path) -> String {
    let mut s = format!("user_version={}\n", user_version(dbp));
    for (t, n) in owned_objects(dbp) {
        s.push_str(&format!("{t} {n}\n"));
    }
    for r in rows(dbp) {
        s.push_str(&format!("{r:?}\n"));
    }
    s
}

// ---------------------------------------------------------------------------------------------
// usage.db — 사용 기록은 skills.db 에 없다

/// `usage.db` 의 스키마(설계 5.11 라). 사용 기록은 `skills.db` 가 아니라 `<dotskills_dir>/usage.db` 에 따로 있고
/// 빌더는 이 파일을 열지도 만들지도 않는다. 이 SQL 은 시험 도구(그리고 쓰는 쪽 ds14·ds16)가 쓴다. 구현 소스에는 넣지 않는다.
pub const USAGE_SCHEMA: &str =
    "CREATE TABLE usage(ts TEXT NOT NULL, skill TEXT NOT NULL, host TEXT NOT NULL, event TEXT NOT NULL, task TEXT);";

pub type UsageRow = (String, String, String, String, Option<String>);

/// 빈 `usage.db` 를 만든다(부모 폴더 포함). 표가 이미 있으면 그대로 둔다.
pub fn create_usage_db(path: &Path) {
    std::fs::create_dir_all(path.parent().expect("has parent")).expect("mkdir");
    let c = Connection::open(path).expect("open usage.db");
    let exists: i64 =
        c.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='usage'", [], |r| r.get(0)).unwrap();
    if exists == 0 {
        c.execute_batch(USAGE_SCHEMA).expect("create usage");
    }
}

/// `usage.db` 에서 행을 rowid 순으로 읽는다.
pub fn usage_rows(usage_db: &Path) -> Vec<UsageRow> {
    let c = open_ro(usage_db);
    let mut st = c.prepare("SELECT ts, skill, host, event, task FROM usage ORDER BY rowid").unwrap();
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

/// `usage.db` 에 행을 더한다(파일·표가 없으면 만든다).
pub fn add_usage(usage_db: &Path, items: &[(&str, &str, &str, &str, Option<&str>)]) {
    create_usage_db(usage_db);
    let c = open_rw(usage_db);
    for (ts, skill, host, event, task) in items {
        c.execute(
            "INSERT INTO usage(ts, skill, host, event, task) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![ts, skill, host, event, task],
        )
        .expect("insert usage");
    }
}

pub fn sample_usage() -> Vec<(&'static str, &'static str, &'static str, &'static str, Option<&'static str>)> {
    vec![
        ("2026-11-09T01:00:00Z", "alpha-writer", "claude", "read", Some("ds13a")),
        ("2026-11-09T01:00:00Z", "alpha-writer", "claude", "read", Some("ds13a")),
        ("2026-11-09T02:30:00Z", "gamma-docs", "codex", "activate", None),
        ("2026-11-08T23:59:59Z", "삭제될-스킬", "opencode", "release", Some("과제-한글")),
        ("2026-11-10T00:00:00Z", "ghost", "claude", "read", Some("")),
    ]
}

pub fn expect_usage(items: &[(&str, &str, &str, &str, Option<&str>)]) -> Vec<UsageRow> {
    items
        .iter()
        .map(|(a, b, c, d, e)| (a.to_string(), b.to_string(), c.to_string(), d.to_string(), e.map(|x| x.to_string())))
        .collect()
}

// ---------------------------------------------------------------------------------------------
// 사용자 개체 — skills.db 안에 사용자가 직접 만든 표(빌더 소유가 아님)

/// 사용자 표의 예. 외래키 참조가 없는 평범한 표.
pub const NOTES_SCHEMA: &str = "CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT);";

/// `skills.db` 안에 사용자 표 `notes` 를 (없으면) 만들고 행을 넣는다.
pub fn add_notes(dbp: &Path, bodies: &[&str]) {
    let c = open_rw(dbp);
    let exists: i64 =
        c.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='notes'", [], |r| r.get(0)).unwrap();
    if exists == 0 {
        c.execute_batch(NOTES_SCHEMA).expect("create notes");
    }
    for b in bodies {
        c.execute("INSERT INTO notes(body) VALUES (?1)", [b]).expect("insert note");
    }
}

/// `notes` 를 rowid 순으로: (id, body).
pub fn note_rows(dbp: &Path) -> Vec<(i64, String)> {
    let c = open_ro(dbp);
    let mut st = c.prepare("SELECT id, body FROM notes ORDER BY rowid").unwrap();
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect()
}

/// 빌더 소유 표의 이름(명세 "소유 개체"): `skills`, FTS 두 표, FTS 보조 표(`*_config/_data/_docsize/_idx`).
/// 빌더는 이 밖에 뷰·트리거·명시 인덱스를 만들지 않는다. `meta`·`usage` 표도 만들지 않는다.
pub const OWNED_TABLES: [&str; 11] = [
    "skills",
    "skills_fts",
    "skills_fts_config",
    "skills_fts_data",
    "skills_fts_docsize",
    "skills_fts_idx",
    "skills_tri",
    "skills_tri_config",
    "skills_tri_data",
    "skills_tri_docsize",
    "skills_tri_idx",
];

/// 개체 목록: (종류, 이름, 소속 표). `sqlite_` 로 시작하는 내부 개체는 뺀다. 정렬되어 있다.
pub fn objects(dbp: &Path) -> Vec<(String, String, String)> {
    let c = open_ro(dbp);
    let mut st = c
        .prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
        .unwrap();
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(|r| r.unwrap()).collect()
}

/// 소유 개체만 (종류, 이름).
pub fn owned_objects(dbp: &Path) -> Vec<(String, String)> {
    objects(dbp).into_iter().filter(|(_, n, _)| OWNED_TABLES.contains(&n.as_str())).map(|(t, n, _)| (t, n)).collect()
}

/// 소유 개체가 아닌 개체의 이름(정렬).
pub fn foreign_objects(dbp: &Path) -> Vec<String> {
    let mut v: Vec<String> = objects(dbp).into_iter().filter(|(_, n, _)| !OWNED_TABLES.contains(&n.as_str())).map(|(_, n, _)| n).collect();
    v.sort();
    v
}

/// `PRAGMA journal_mode` 를 소문자로.
pub fn journal_mode(dbp: &Path) -> String {
    open_ro(dbp).query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0)).expect("journal_mode").to_lowercase()
}

/// 파일 이름 목록(정렬) — 임시 파일이 남지 않았는지 볼 때.
pub fn listing(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .expect("read_dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// 폴더 안 모든 파일의 (상대 경로 → 바이트, 수정 시각). 읽기 전용 시험용.
pub fn snapshot(dir: &Path) -> BTreeMap<String, (Vec<u8>, Option<std::time::SystemTime>)> {
    fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<String, (Vec<u8>, Option<std::time::SystemTime>)>) {
        for e in std::fs::read_dir(cur).expect("read_dir") {
            let e = e.expect("entry");
            let p = e.path();
            let rel = to_slash(p.strip_prefix(base).unwrap());
            if e.file_type().unwrap().is_dir() {
                out.insert(format!("{rel}/"), (Vec::new(), None));
                walk(base, &p, out);
            } else {
                let m = std::fs::metadata(&p).ok().and_then(|m| m.modified().ok());
                out.insert(rel, (std::fs::read(&p).unwrap_or_default(), m));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

pub fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// skill-examples.json 의 `desc_hash`: sha256 hex of JSON.stringify([name, desc]).
pub fn example_hash(name: &str, desc: &str) -> String {
    sha256_hex(&serde_json::to_string(&serde_json::json!([name, desc])).unwrap())
}

/// 만든 바이너리 `dotskills` 를 실행한다. envs 는 자식 프로세스에만 더한다.
pub fn cli(args: &[&str], envs: &[(&str, &Path)]) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_dotskills"));
    c.args(args);
    for (k, v) in envs {
        c.env(k, v);
    }
    c.output().expect("run dotskills")
}

/// 작업 폴더(cwd)를 정해 실행한다. 상대 경로 인자 시험용.
pub fn cli_in(cwd: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_dotskills")).args(args).current_dir(cwd).output().expect("run dotskills")
}

pub fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

pub fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}
