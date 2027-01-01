// ds01 계약 시험 공용 도구. 계약의 일부라서 구현 과제가 고칠 수 없다.
#![allow(dead_code)]

use chrono::{DateTime, TimeZone, Utc};
use dotskills::active::{load, Active, ActiveError};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

pub const NOW_RFC3339: &str = "2026-11-08T12:00:00Z";

/// 저장소 루트 = engine/ 의 부모.
pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("engine has a parent")
        .to_path_buf()
}

pub fn golden_text() -> String {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/active_ok.json");
    std::fs::read_to_string(p).expect("golden active_ok.json")
}

pub fn golden_value() -> Value {
    serde_json::from_str(&golden_text()).expect("golden is valid JSON")
}

pub fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 8, 12, 0, 0).unwrap()
}

pub fn ts(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .expect("rfc3339")
        .with_timezone(&Utc)
}

/// 시험마다 따로 쓰는 빈 작업 폴더(E: 의 target 아래, tag 로 구분).
pub fn sandbox(tag: &str) -> PathBuf {
    // 여러 시험 파일이 한 프로세스에서 돌아 꼬리표만으로는 겹칠 수 있다.
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("ds01-{}-{}-{}", tag, std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).expect("create sandbox");
    crate::scratch::remove_later(&d);
    d
}

/// active.json 을 text 로 가진 가짜 저장소 폴더.
pub fn temp_repo(tag: &str, text: &str) -> PathBuf {
    let d = sandbox(tag);
    std::fs::write(d.join("active.json"), text.as_bytes()).expect("write active.json");
    d
}

pub fn temp_repo_value(tag: &str, v: &Value) -> PathBuf {
    temp_repo(tag, &serde_json::to_string_pretty(v).unwrap())
}

pub fn load_value(tag: &str, v: &Value) -> Result<Active, ActiveError> {
    let repo = temp_repo_value(tag, v);
    load(&repo, None, now())
}

/// 골든에 core·official 밖의 스킬(pdf, xlsx, docx)을 skills 로만 더한 값.
pub fn golden_with_extra_skills() -> Value {
    let mut v = golden_value();
    let skills = v["skills"].as_object_mut().unwrap();
    for name in ["pdf", "xlsx", "docx"] {
        skills.insert(
            name.to_string(),
            json!({
                "source": format!("skills/{name}"),
                "hosts": { "claude": "skills-dir" },
                "required": false,
                "triggers": []
            }),
        );
    }
    v
}

pub fn entry(name: &str, scope: &str, started: &str, expires: Option<&str>) -> Value {
    let mut e = json!({ "name": name, "scope": scope, "started": started });
    if let Some(x) = expires {
        e["expires"] = json!(x);
    }
    e
}

pub fn local_doc(entries: &[Value]) -> String {
    serde_json::to_string_pretty(&json!({ "entries": entries })).unwrap()
}

pub fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, bytes).expect("write file");
    p
}

pub fn codes(a: &Active) -> Vec<String> {
    a.warnings.iter().map(|w| w.code.clone()).collect()
}

/// 만든 바이너리 `dotskills` 를 실행한다.
pub fn cli(args: &[&str], cwd: Option<&Path>) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_dotskills"));
    c.args(args);
    if let Some(d) = cwd {
        c.current_dir(d);
    }
    c.output().expect("run dotskills")
}

pub fn text(b: &[u8]) -> String {
    String::from_utf8_lossy(b).into_owned()
}

/// 시험 실행 파일에 `--exact` 로 넘길 이름. `module_path!()` 에서 크레이트 이름을 뗀다.
pub fn test_path(module: &str, test: &str) -> String {
    format!("{}::{test}", module.split_once("::").expect("module inside a test crate").1)
}

/// 프로세스 전체에 걸리는 것(환경 변수)을 바꾸는 시험의 첫 줄에 둔다. 같은 크레이트의 시험들이 스레드로 함께 돌기 때문이다.
/// 그 시험만 도는 자식 프로세스를 띄워 통과를 확인하고 `false` 를 돌려준다. 자식 안에서는 `true` 다.
pub fn alone_in_process(test: &str) -> bool {
    const MARK: &str = "DOTSKILLS_TEST_ALONE";
    if std::env::var_os(MARK).is_some() {
        return true;
    }
    let output = Command::new(std::env::current_exe().expect("current_exe"))
        .args(["--exact", test, "--nocapture", "--test-threads=1"])
        .env(MARK, "1")
        .output()
        .expect("run the test alone");
    let (out, err) = (String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(output.status.success() && out.contains("1 passed"), "{test}: 자식 프로세스에서 실패\n{out}\n{err}");
    false
}
