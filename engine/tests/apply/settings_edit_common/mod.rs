// ds11a1 계약 시험 공용 도구(settings_edit 함수 직접 호출용). 구현 과제가 고칠 수 없다.
// 환경 변수를 읽지 않고 자식 프로세스를 띄우지 않는다. 임시 폴더는 `CARGO_TARGET_TMPDIR`(target/tmp) 아래만 쓴다.
#![allow(dead_code)]

use dotskills::host::claude_apply::settings_edit::{plan_settings, PlanInput, SettingsPlan};
use dotskills::host::claude_apply::ApplyError;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// 가짜 홈: 공백이 든 E: 경로(실제로 만들지 않는다 — 순수 함수 시험이다).
pub fn fake_home() -> PathBuf {
    PathBuf::from("E:\\ds11a1 fake\\home dir")
}

pub fn set(items: &[&str]) -> BTreeSet<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

/// 정본·폴더·base_hooks 를 묶은 입력 보관함. `input()` 이 `PlanInput` 을 빌려 준다.
pub struct Env {
    pub canon: BTreeSet<String>,
    pub dirs: BTreeSet<String>,
    pub base: Vec<String>,
    pub home: String,
}

impl Env {
    /// 원본 ds11a 의 가짜 홈과 같은 상황: 정본 = codemap · dual-track · superpowers · github,
    /// base_hooks = dotskills-wip · github-rate, 홈 스킬 폴더 = codemap · dual-track · heretic · youtube-research · synced.
    pub fn new() -> Env {
        Env {
            canon: set(&["codemap", "dual-track", "superpowers", "github"]),
            dirs: set(&["codemap", "dual-track", "heretic", "youtube-research", "synced"]),
            base: vec!["dotskills-wip".to_owned(), "github-rate".to_owned()],
            home: fake_home().to_string_lossy().into_owned(),
        }
    }
    pub fn with_home(mut self, home: &str) -> Env {
        self.home = home.to_owned();
        self
    }
    pub fn with_dirs(mut self, dirs: &[&str]) -> Env {
        self.dirs = set(dirs);
        self
    }
    pub fn input(&self) -> PlanInput<'_> {
        PlanInput { canon: &self.canon, home: &self.home, base_hooks: &self.base, skill_dirs: &self.dirs }
    }
}

pub fn plan_ok(bytes: &[u8], env: &Env) -> SettingsPlan {
    match plan_settings(Some(bytes), &env.input()) {
        Ok(p) => p,
        Err(e) => panic!("plan failed: {e} (input {:?})", String::from_utf8_lossy(&bytes[..bytes.len().min(300)])),
    }
}

pub fn plan_err(bytes: &[u8], env: &Env) -> ApplyError {
    match plan_settings(Some(bytes), &env.input()) {
        Ok(p) => panic!("expected an error, got {p:?} (input {:?})", String::from_utf8_lossy(&bytes[..bytes.len().min(300)])),
        Err(e) => e,
    }
}

/// 새 바이트(없으면 입력 그대로)를 문자열로.
pub fn result_text(bytes: &[u8], env: &Env) -> String {
    let p = plan_ok(bytes, env);
    String::from_utf8(p.new_bytes.unwrap_or_else(|| bytes.to_vec())).expect("utf-8 result")
}

/// 시험마다 따로 쓰는 빈 폴더(E: 의 target/tmp 아래).
pub fn sandbox(tag: &str) -> PathBuf {
    // 여러 시험 파일이 한 프로세스에서 돌아 꼬리표만으로는 겹칠 수 있다.
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("ds11a1-{}-{}-{}", tag, std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).expect("create sandbox");
    crate::scratch::remove_later(&d);
    d
}

/// 폴더 직계 파일 이름 목록(바이트 순).
pub fn names_in(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .expect("read_dir")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// `{"hooks": {<body>}}` 한 줄 문서.
pub fn hooks_doc(body: &str) -> String {
    format!("{{\"hooks\": {{{body}}}}}")
}

/// 슬래시 형태 경로.
pub fn fwd(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// `command` 형 훅 JSON 한 개.
pub fn cmd_hook(command: &str) -> String {
    format!("{{\"type\": \"command\", \"command\": {}}}", serde_json::to_string(command).unwrap())
}

/// `command` + `args` 형 훅 JSON 한 개.
pub fn cmd_args_hook(command: &str, args: &[&str]) -> String {
    format!(
        "{{\"type\": \"command\", \"command\": {}, \"args\": {}}}",
        serde_json::to_string(command).unwrap(),
        serde_json::to_string(args).unwrap()
    )
}
