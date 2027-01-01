// ds12a 계약 시험 공용 도구(config.toml 편집·AGENTS.md 관리 블록·원자적 쓰기). 구현 과제가 고칠 수 없다.
// 환경 변수를 읽지 않고 자식 프로세스를 띄우지 않는다. 임시 폴더는 `CARGO_TARGET_TMPDIR`(target/tmp) 아래만 쓴다.
// 기대 바이트는 시험이 문자열 리터럴로 직접 쓴다(여기에는 구현 함수를 다시 만든 것이 없다).
#![allow(dead_code)]

use dotskills::host::claude_apply::ApplyError;
use dotskills::host::codex_apply::toml_edit::{plan_codex_plugins, PluginsInput, TomlPlan};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

pub fn set(items: &[&str]) -> BTreeSet<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

/// 시험마다 따로 쓰는 빈 폴더(target/tmp 아래).
pub fn sandbox(tag: &str) -> PathBuf {
    // 여러 시험 파일이 한 프로세스에서 돌아 꼬리표만으로는 겹칠 수 있다.
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let d = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("ds12a-{}-{}-{}", tag, std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).expect("create sandbox");
    crate::scratch::remove_later(&d);
    d
}

/// 폴더 직계 이름 목록(바이트 순).
pub fn names_in(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .expect("read_dir")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// 실패를 모아 한 번에 보고한다(표 시험에서 한 행이 다음 행을 가리지 않게).
#[derive(Default)]
pub struct Fails {
    items: Vec<String>,
}

impl Fails {
    pub fn push(&mut self, message: String) {
        self.items.push(message);
    }
    pub fn finish(self) {
        assert!(self.items.is_empty(), "{}건 실패:\n{}", self.items.len(), self.items.join("\n"));
    }
}

pub fn plan_toml(bytes: Option<&[u8]>, on: &[&str], off: &[&str]) -> Result<TomlPlan, ApplyError> {
    let on = set(on);
    let off = set(off);
    plan_codex_plugins(bytes, &PluginsInput { on: &on, off: &off })
}

/// TOML 표 시험의 한 행. `expect: None` 은 "바이트가 바뀌지 않는다(new_bytes == None)"이다.
pub struct Case {
    pub name: &'static str,
    pub input: &'static str,
    pub on: &'static [&'static str],
    pub off: &'static [&'static str],
    pub expect: Option<&'static str>,
    pub changed: &'static [&'static str],
}

/// 행마다: ① 기대 바이트·바뀐 키 목록 ② 결과가 올바른 TOML 이고 의미(켜질 키는 true, 꺼질 키는 true 가 아님)가 맞는다
/// ③ 결과에 같은 입력을 다시 적용하면 변화 0(new_bytes == None, 바뀐 키 없음).
pub fn run_cases(cases: &[Case]) {
    let mut fails = Fails::default();
    for c in cases {
        let plan = match plan_toml(Some(c.input.as_bytes()), c.on, c.off) {
            Ok(p) => p,
            Err(e) => {
                fails.push(format!("[{}] 뜻밖의 오류: {e}", c.name));
                continue;
            }
        };
        match (&plan.new_bytes, c.expect) {
            (None, None) => {}
            (Some(got), Some(want)) => {
                if got.as_slice() != want.as_bytes() {
                    fails.push(format!("[{}] 바이트가 다르다\n  기대 {:?}\n  실제 {:?}", c.name, want, String::from_utf8_lossy(got)));
                }
            }
            (Some(got), None) => fails.push(format!("[{}] 바뀌면 안 되는데 바뀌었다: {:?}", c.name, String::from_utf8_lossy(got))),
            (None, Some(want)) => fails.push(format!("[{}] 바뀌어야 하는데 new_bytes 가 None 이다(기대 {:?})", c.name, want)),
        }
        let want_changed: Vec<String> = c.changed.iter().map(|s| (*s).to_owned()).collect();
        if plan.changed_keys != want_changed {
            fails.push(format!("[{}] 바뀐 키 목록이 다르다: 기대 {:?} 실제 {:?}", c.name, want_changed, plan.changed_keys));
        }
        let out: &[u8] = plan.new_bytes.as_deref().unwrap_or(c.input.as_bytes());
        let text = String::from_utf8_lossy(out).into_owned();
        let body = text.strip_prefix('\u{feff}').unwrap_or(&text);
        match toml::from_str::<toml::Value>(body) {
            Ok(parsed) => {
                for key in c.on {
                    let enabled = parsed.get("plugins").and_then(|p| p.get(*key)).and_then(|t| t.get("enabled")).and_then(|v| v.as_bool());
                    if enabled != Some(true) {
                        fails.push(format!("[{}] 결과에서 {key} 가 켜져 있지 않다", c.name));
                    }
                }
                for key in c.off {
                    let enabled = parsed.get("plugins").and_then(|p| p.get(*key)).and_then(|t| t.get("enabled")).and_then(|v| v.as_bool());
                    if enabled == Some(true) {
                        fails.push(format!("[{}] 결과에서 {key} 가 아직 켜져 있다", c.name));
                    }
                }
            }
            Err(e) => fails.push(format!("[{}] 결과가 올바른 TOML 이 아니다: {e}", c.name)),
        }
        match plan_toml(Some(out), c.on, c.off) {
            Ok(again) => {
                if again.new_bytes.is_some() || !again.changed_keys.is_empty() {
                    fails.push(format!("[{}] 두 번째 적용이 변화 0 이 아니다: {again:?}", c.name));
                }
            }
            Err(e) => fails.push(format!("[{}] 두 번째 적용이 오류: {e}", c.name)),
        }
    }
    fails.finish();
}
