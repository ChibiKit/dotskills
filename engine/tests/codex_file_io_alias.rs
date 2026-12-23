// ds12a 계약 보충 2 (GPT 79-D 반려 P1): 새 파일 만들기의 임시 후보 이름이 대상 이름과 같아지는 충돌.
// 결정된 동작: 임시 후보 `.dotskills-{id}.tmp` 가 대상 이름과 같으면 그 후보는 쓰지 않고(만들기 전에 건너뛰고) 다음 후보로 간다.
// 정리 단계는 공개된 대상을 절대 지우지 않는다. 결과는 `Ok(true)`, 대상은 넘긴 바이트 그대로, 임시 후보 잔존 0.
//
// 충돌 만들기: 새 폴더에 `.dotskills-0.tmp` 부터 `.dotskills-{K-1}.tmp` 까지 K 개를 미리 만들고(내용은 각자 번호 문자열), 대상은 `.dotskills-{K}.tmp` 로 정한다.
// 임시 후보 번호는 프로세스 안에서 0부터 올라가므로 후보가 K 에 닿는 순간 대상 이름과 같아진다(앞 번호는 모두 이미 있어 건너뛴다).
// 번호가 프로세스 전체에서 공유되므로 이 파일의 모든 시험은 하나의 자물쇠 아래에서 차례로 돌고, 시나리오마다 K 를 100 씩 키운다
// (앞 시나리오가 쓴 번호가 K 를 넘어 버리면 충돌이 일어나지 않아 시험이 헛통과한다). 기대 바이트는 리터럴로 직접 썼다.
// 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::file_io::write_codex_file;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};

static SERIAL: Mutex<()> = Mutex::new(());
static LAST_K: AtomicUsize = AtomicUsize::new(0);

fn serial() -> MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(|e| e.into_inner())
}

/// 자물쇠를 쥔 채로만 부른다. 첫 시나리오는 800, 그 뒤로는 100 씩 키운다.
fn next_k() -> usize {
    let k = match LAST_K.load(Ordering::SeqCst) {
        0 => 800,
        prev => prev + 100,
    };
    LAST_K.store(k, Ordering::SeqCst);
    k
}

#[derive(Clone, Copy, PartialEq)]
enum Shape {
    /// `폴더/.dotskills-K.tmp`
    Plain,
    /// `폴더/./.dotskills-K.tmp`
    DotSegment,
    /// `폴더/하위/../.dotskills-K.tmp`
    ParentSegment,
    /// `폴더/.DOTSKILLS-K.TMP` (대소문자를 무시하는 파일 시스템 전용)
    UpperCase,
}

struct Scenario {
    root: PathBuf,
    k: usize,
    /// 폴더 안에서 실제로 보여야 하는 대상 파일 이름.
    name: String,
    /// `write_codex_file` 에 넘기는 경로(별칭일 수 있다).
    target: PathBuf,
    has_sub: bool,
}

fn prepare(tag: &str, shape: Shape) -> Scenario {
    let k = next_k();
    let root = sandbox(tag);
    for i in 0..k {
        std::fs::write(root.join(format!(".dotskills-{i}.tmp")), i.to_string()).unwrap();
    }
    let name = if shape == Shape::UpperCase { format!(".DOTSKILLS-{k}.TMP") } else { format!(".dotskills-{k}.tmp") };
    let mut has_sub = false;
    let target = match shape {
        Shape::DotSegment => root.join(".").join(&name),
        Shape::ParentSegment => {
            std::fs::create_dir(root.join("sub")).unwrap();
            has_sub = true;
            root.join("sub").join("..").join(&name)
        }
        Shape::Plain | Shape::UpperCase => root.join(&name),
    };
    Scenario { root, k, name, target, has_sub }
}

/// 대상은 `b"managed\n"` 이고, 미리 만든 K 개는 내용 불변, 그 밖의 이름(임시 후보 잔존)은 없다.
fn check_state(s: &Scenario, label: &str, fails: &mut Fails) {
    match std::fs::read(s.root.join(&s.name)) {
        Ok(bytes) => {
            if bytes != b"managed\n" {
                fails.push(format!("[{label}] 대상 바이트가 다르다: {:?}", String::from_utf8_lossy(&bytes)));
            }
        }
        Err(e) => fails.push(format!("[{label}] 대상 {} 를 읽지 못했다(지워졌을 수 있다): {e}", s.name)),
    }
    let mut changed = 0usize;
    for i in 0..s.k {
        let precreated = s.root.join(format!(".dotskills-{i}.tmp"));
        if std::fs::read(&precreated).ok().as_deref() != Some(i.to_string().as_bytes()) {
            changed += 1;
        }
    }
    if changed > 0 {
        fails.push(format!("[{label}] 미리 만든 파일 {changed}개가 지워졌거나 내용이 바뀌었다"));
    }
    let expected_count = s.k + 1 + usize::from(s.has_sub);
    let names = names_in(&s.root);
    if names.len() != expected_count {
        let extras: Vec<&String> = names
            .iter()
            .filter(|n| {
                let pre = n.strip_prefix(".dotskills-").and_then(|r| r.strip_suffix(".tmp")).and_then(|r| r.parse::<usize>().ok());
                **n != s.name && n.as_str() != "sub" && pre.is_none_or(|i| i >= s.k)
            })
            .take(5)
            .collect();
        fails.push(format!("[{label}] 폴더 항목이 {}개(기대 {expected_count}), 예상 밖의 이름: {extras:?}", names.len()));
    }
}

fn run_collision(tag: &str, shape: Shape, fails: &mut Fails) {
    let s = prepare(tag, shape);
    // 첫 호출: 대상이 없고 만들기 허용. 후보가 대상 이름에 닿아도 대상을 지우지 않고 성공해야 한다.
    match write_codex_file(&s.target, b"managed\n", true) {
        Ok(true) => {}
        other => fails.push(format!("[{tag}] 첫 호출이 Ok(true) 가 아니다: {other:?}")),
    }
    check_state(&s, &format!("{tag}/첫 호출 뒤"), fails);
    // 두 번째 호출: 대상이 이미 있고 바이트가 같다. 변화 없음.
    match write_codex_file(&s.target, b"managed\n", true) {
        Ok(false) => {}
        other => fails.push(format!("[{tag}] 두 번째 호출이 Ok(false) 가 아니다: {other:?}")),
    }
    check_state(&s, &format!("{tag}/두 번째 호출 뒤"), fails);
}

// 시나리오는 K 가 커지는 정해진 순서로 한 시험 함수(맨 아래)에서만 돈다. 시험 함수를 나누면 실행 순서가 정해지지 않아
// 큰 K 가 먼저 돌았을 때 카운터가 뒤 시나리오의 K 를 지나가 충돌이 안 생기는 헛통과가 난다.
fn scenario_plain_and_control(fails: &mut Fails) {
    let fails = &mut *fails;
    run_collision("alias-plain", Shape::Plain, fails);
    // 대조군: 충돌 없는 평범한 이름의 새로 만들기는 종전처럼 Ok(true), 잔존 0.
    let root = sandbox("alias-control");
    let path = root.join("AGENTS.md");
    match write_codex_file(&path, b"managed\n", true) {
        Ok(true) => {}
        other => fails.push(format!("[대조군] Ok(true) 가 아니다: {other:?}")),
    }
    if std::fs::read(&path).ok().as_deref() != Some(&b"managed\n"[..]) {
        fails.push("[대조군] 대상 바이트가 다르다".to_owned());
    }
    if names_in(&root) != vec!["AGENTS.md".to_owned()] {
        fails.push(format!("[대조군] 폴더에 다른 이름이 남았다: {:?}", names_in(&root)));
    }
}

fn scenario_dot_and_parent_alias(fails: &mut Fails) {
    run_collision("alias-dot", Shape::DotSegment, fails);
    run_collision("alias-parent", Shape::ParentSegment, fails);
}

#[cfg(windows)]
fn scenario_upper_case_on_windows(fails: &mut Fails) {
    // 윈도 파일 시스템은 대소문자를 구별하지 않는다: `.DOTSKILLS-K.TMP` 도 후보 `.dotskills-K.tmp` 와 같은 파일이다.
    run_collision("alias-upper", Shape::UpperCase, fails);
}

#[test]
fn new_file_named_like_a_temp_candidate_is_created_and_kept_in_every_name_shape() {
    let _guard = serial();
    let mut fails = Fails::default();
    scenario_plain_and_control(&mut fails);
    scenario_dot_and_parent_alias(&mut fails);
    #[cfg(windows)]
    scenario_upper_case_on_windows(&mut fails);
    fails.finish();
}
