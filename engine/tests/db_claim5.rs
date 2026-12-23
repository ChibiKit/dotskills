// ds13a2m 3회차 반례 보충: 임시 후보 이름이 공개 DB 파일 이름과 "같은 이름으로 보일 수 있는" 철자일 때의 충돌.
// 구현 과제는 이 파일을 고칠 수 없다. 규칙은 `.dualtrack/ds13a2m/spec.md` 의 규칙 4 와 확장된 "시험 전용 훅" 정의.
//
// 결함 4: 2회차 구현은 `candidate == target`(글자 그대로 같음)일 때만 후보를 건너뛴다. 그러나 대소문자를 구분하지 않는
//         파일시스템(Windows NTFS 기본, macOS 기본, WSL DrvFs)에서는 공개 이름 `.CLAIM-<PID>-0` 과 후보 `.claim-<PID>-0` 이
//         같은 파일이다(Windows 에서는 끝 점·공백도 같은 파일). 후보 생성이 곧 공개 이름 생성이 되고, 그 사이 다른 연결이 커밋한
//         표를 정리 단계가 지운다.
//         규칙: 두 이름을 각각 (끝의 점과 공백을 모두 뗀 뒤) ASCII 소문자로 바꿔 비교해 같으면 그 후보를 건너뛰고 다음 순번으로 간다.
//
// 이 시험은 대소문자를 구분하는 파일시스템(독립 Linux)에서도 결정적으로 실패해야 하므로, 파일시스템 동작이 아니라
// 훅이 알려 주는 **후보 파일 이름**(`created` 파일의 내용)을 접어서 공개 이름과 비교한다.
//
// 시험 전용 훅(명세 정의, db_claim4 확장): `created` 는 이제 내용이 임시 파일의 파일 이름(부모 폴더 없이, UTF-8, 줄바꿈 없음,
// 예 `.claim-12345-1`)인 파일이다. 구현은 `created` 가 내용이 빈 채로 보이는 순간이 없게 쓴다(임시 이름에 쓰고 이름 바꾸기).
//
// 전부 유닉스 전용이다(`sh` 의 `$$` 와 `exec`). 임시 폴더는 db_common 의 Work 가 쓰는 target/tmp 아래만 쓴다.
#![allow(unused_imports, dead_code)]
mod db_common;

use db_common::*;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const CREATED_ENV: &str = "DOTSKILLS_TEST_CLAIM_CREATED_HOOK_DIR";

/// 규칙 4 의 접기: 끝의 점과 공백을 모두 떼고 ASCII 소문자로 바꾼다.
fn fold(name: &str) -> String {
    name.trim_end_matches(['.', ' ']).to_ascii_lowercase()
}

/// 폴더 안에서 접은 이름이 `.claim-` 으로 시작하는 이름들(대소문자 무시).
fn claim_like_names(dir: &Path) -> Vec<String> {
    listing(dir).into_iter().filter(|n| n.to_ascii_lowercase().starts_with(".claim-")).collect()
}

fn spawn_child(w: &Work, hook: &Path, db_expr: &str) -> Child {
    let (h, r) = (s(&w.home), s(&w.repo));
    let bin = env!("CARGO_BIN_EXE_dotskills");
    let dir = s(w.db.parent().unwrap());
    // $1 = 폴더, $2 = 엔진 바이너리, $3 = home, $4 = repo
    let script = format!(
        "dir=\"$1\"; bin=\"$2\"; home=\"$3\"; repo=\"$4\"; cd \"$dir\" && exec \"$bin\" db build --home \"$home\" --repo \"$repo\" --db {db_expr}"
    );
    Command::new("sh")
        .args(["-c", &script, "sh", &dir, bin, &h, &r])
        .env_remove("DOTSKILLS_TEST_CLAIM_HOOK_DIR")
        .env_remove("DOTSKILLS_TEST_CLAIM_LINK_ERROR")
        .env(CREATED_ENV, hook)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn sh")
}

/// `created` 가 나타나고 내용이 비어 있지 않을 때까지 기다려(최대 12초) 내용을 돌려준다. 자식이 먼저 끝나면 None.
fn wait_created_content(hook: &Path, child: &mut Child) -> Option<String> {
    let created = hook.join("created");
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(12) {
        if let Ok(bytes) = std::fs::read(&created) {
            if !bytes.is_empty() {
                return Some(String::from_utf8_lossy(&bytes).into_owned());
            }
        }
        if child.try_wait().expect("try_wait").is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    // 자식이 끝난 직후라도 마지막으로 한 번 읽는다.
    std::fs::read(&created).ok().filter(|b| !b.is_empty()).map(|b| String::from_utf8_lossy(&b).into_owned())
}

fn release(hook: &Path) {
    std::fs::write(hook.join("go"), b"").unwrap();
}

fn finish(child: Child) -> std::process::Output {
    child.wait_with_output().expect("wait child")
}

/// 공개 DB 이름이 `public_tmpl`(`{pid}` 자리에 자식 PID) 인 경우 하나. `db_expr` 는 sh 안에서 풀리는 DB 경로 조각이고 `$$` 가 자식 PID 다.
fn case(tag: &str, db_expr: &str, public_tmpl: &str) {
    let w = Work::empty(&format!("ds13a2m-claim5-{tag}"));
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let dir = w.db.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();

    let mut child = spawn_child(&w, &hook, db_expr);
    let pid = child.id();
    let public_name = public_tmpl.replace("{pid}", &pid.to_string());
    let Some(candidate) = wait_created_content(&hook, &mut child) else {
        let _ = child.kill();
        let out = finish(child);
        panic!("임시 파일을 만든 직후 훅({CREATED_ENV})에 도달하지 못했거나 `created` 에 후보 파일 이름이 없다: 종료 {:?} {:?}", out.status.code(), text(&out.stderr));
    };
    // 단정 1: 훅이 알려 준 후보 파일 이름이 공개 이름과 "같은 이름으로 보일" 수 없다.
    let judged_same = fold(&candidate) == fold(&public_name);
    // 자식을 풀어 정리한 뒤에 단정한다(실패해도 자식이 매달리지 않게).
    release(&hook);
    let out = finish(child);
    let se = text(&out.stderr);
    assert!(
        !judged_same,
        "후보 `{candidate}` 를 접은 값이 공개 이름 `{public_name}` 을 접은 값 `{}` 과 같다: 대소문자 무시·끝 점/공백 파일시스템에서는 같은 파일이 된다",
        fold(&public_name)
    );
    assert!(candidate.starts_with(".claim-"), "후보는 `.claim-` 으로 시작해야 한다: {candidate:?}");

    assert_ne!(out.status.code(), Some(101), "패닉: {se:?}");
    assert_eq!(out.status.code(), Some(0), "{se:?}");
    let public = dir.join(&public_name);
    assert!(public.exists(), "공개 DB `{public_name}` 가 있어야 한다: {:?}", listing(&dir));
    assert_eq!(names(&public), ["alpha"], "공개 DB 가 열리고 행이 있어야 한다");
    assert_eq!(
        claim_like_names(&dir).len(),
        1,
        "대소문자를 무시하고 센 `.claim-` 이름은 공개 DB 하나뿐이어야 한다: {:?}",
        listing(&dir)
    );
}

#[cfg(unix)]
#[test]
fn upper_case_public_name_is_not_used_as_candidate() {
    case("upper", "\"$dir/.CLAIM-$$-0\"", ".CLAIM-{pid}-0");
}

#[cfg(unix)]
#[test]
fn mixed_case_public_name_is_not_used_as_candidate() {
    case("mixed", "\"$dir/.Claim-$$-0\"", ".Claim-{pid}-0");
}

#[cfg(unix)]
#[test]
fn trailing_dot_public_name_is_not_used_as_candidate() {
    case("dot", "\"$dir/.claim-$$-0.\"", ".claim-{pid}-0.");
}

#[cfg(unix)]
#[test]
fn trailing_space_public_name_is_not_used_as_candidate() {
    case("space", "\"$dir/.claim-$$-0 \"", ".claim-{pid}-0 ");
}

#[cfg(unix)]
#[test]
fn upper_case_with_two_trailing_dots_is_not_used_as_candidate() {
    case("upperdots", "\"$dir/.CLAIM-$$-0..\"", ".CLAIM-{pid}-0..");
}

/// 대조군: 공개 이름이 일반 이름이면 훅 내용이 `.claim-` 으로 시작하는 후보 파일 이름이고 종료 0 이다(2회차 구현도 통과한다).
#[cfg(unix)]
#[test]
fn ordinary_name_candidate_content_is_claim_prefixed() {
    let w = Work::empty("ds13a2m-claim5-ordinary");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let dir = w.db.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();

    let mut child = spawn_child(&w, &hook, "\"$dir/skills.db\"");
    let Some(candidate) = wait_created_content(&hook, &mut child) else {
        let _ = child.kill();
        let out = finish(child);
        panic!("훅({CREATED_ENV})에 도달하지 못했거나 `created` 에 후보 파일 이름이 없다: 종료 {:?} {:?}", out.status.code(), text(&out.stderr));
    };
    release(&hook);
    let out = finish(child);
    let se = text(&out.stderr);

    assert!(candidate.starts_with(".claim-"), "후보 파일 이름은 `.claim-` 으로 시작해야 한다: {candidate:?}");
    assert!(!candidate.contains('/') && !candidate.contains('\n'), "부모 폴더와 줄바꿈 없는 파일 이름이어야 한다: {candidate:?}");
    assert_eq!(out.status.code(), Some(0), "{se:?}");
    assert_eq!(names(&w.db), ["alpha"]);
    assert_eq!(listing(&dir), ["skills.db"], "후보는 정리돼야 한다");
}
