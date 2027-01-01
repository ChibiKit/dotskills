// ds11a2m 계약 시험 보충(GPT 73-D 반려 P2 3건, 2회차): 복사 중 노출 · 소스 최상위 폴더 0500/0550 · 계획 뒤 권한 변경과 사후 불일치.
// 기존 apply_skills_mode1.rs 와 그 밖의 시험 파일 · skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다. 유닉스 전용이다.
// 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수는 읽지도 바꾸지도 않는다. umask 시험은 시험 실행 파일을 `sh -c 'umask …'` 로 다시 띄운 서브프로세스에서 돈다.
// 실패 표기는 mode1 · hold3 와 같다: 실행 실패는 `ApplyError.code == "apply-failed"`.
#![cfg(unix)]

#[allow(unused_imports)]
use crate::common;
use dotskills::host::claude_apply::skills::*;
use dotskills::host::claude_apply::ApplyError;
#[allow(unused_imports)]
use crate::skills_common::*;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::time::Duration;

/// 상대 경로(루트는 빈 문자열) → 권한 비트 `mode & 0o7777`. 링크는 키 끝 `@`, 값 0(따라가지 않는다).
type Modes = BTreeMap<String, u32>;

fn chmod(p: &Path, mode: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap_or_else(|e| panic!("chmod {mode:o} {}: {e}", p.display()));
}

fn mode_of(p: &Path) -> u32 {
    std::fs::symlink_metadata(p).unwrap().mode() & 0o7777
}

fn modes(root: &Path) -> Modes {
    fn walk(base: &Path, d: &Path, out: &mut Modes) {
        for e in std::fs::read_dir(d).unwrap() {
            let p = e.unwrap().path();
            let rel = p.strip_prefix(base).unwrap().to_string_lossy().into_owned();
            let md = std::fs::symlink_metadata(&p).unwrap();
            if md.file_type().is_symlink() {
                out.insert(format!("{rel}@"), 0);
            } else {
                out.insert(rel, md.mode() & 0o7777);
                if md.is_dir() {
                    walk(base, &p, out);
                }
            }
        }
    }
    let mut out = Modes::new();
    out.insert(String::new(), mode_of(root));
    walk(root, root, &mut out);
    out
}

/// 트리 전체(링크 제외)의 폴더를 `d`, 파일을 `f` 로 바꾼다. 자식을 먼저 바꾼 뒤 폴더 자신을 바꾼다(0500 폴더 안을 못 바꾸는 일이 없게).
fn chmod_tree(p: &Path, d: u32, f: u32) {
    let md = std::fs::symlink_metadata(p).unwrap();
    if md.file_type().is_symlink() {
        return;
    }
    if md.is_dir() {
        for e in std::fs::read_dir(p).unwrap() {
            chmod_tree(&e.unwrap().path(), d, f);
        }
        chmod(p, d);
    } else {
        chmod(p, f);
    }
}

/// 임시 트리를 지울 수 있게 모든 폴더를 0700 으로 되돌린다(링크는 따라가지 않는다).
fn restore_perms(p: &Path) {
    let Ok(md) = std::fs::symlink_metadata(p) else { return };
    if md.file_type().is_symlink() || !md.is_dir() {
        return;
    }
    let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700));
    if let Ok(rd) = std::fs::read_dir(p) {
        for e in rd.flatten() {
            restore_perms(&e.path());
        }
    }
}

/// 시험이 끝나거나 패닉해도 임시 트리의 폴더 권한을 풀고 지운다.
struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        restore_perms(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn has_tmp_leftover(home: &Path) -> bool {
    tree(home).keys().any(|k| k.split('/').any(|seg| seg.starts_with(".dotskills-tmp")))
}

// ---------------------------------------------------------------- 1. 복사 중 노출

const SECRET: &str = "TOP-SECRET-DO-NOT-LEAK";
const BIG: usize = 64 * 1024 * 1024;

#[derive(Default)]
struct Watch {
    bad: BTreeSet<String>,
    content_seen: u64,
}

/// `p` 아래를 훑어, 내용이 1바이트라도 든 파일이 0600 보다 넓거나 폴더가 0700 보다 넓으면 기록한다(링크는 따라가지 않는다).
fn scan_tree(home: &Path, p: &Path, w: &mut Watch) {
    let Ok(md) = std::fs::symlink_metadata(p) else { return };
    if md.file_type().is_symlink() {
        return;
    }
    let mode = md.mode() & 0o7777;
    let rel = p.strip_prefix(home).unwrap_or(p).to_string_lossy().into_owned();
    if md.is_dir() {
        if mode & !0o700 != 0 {
            w.bad.insert(format!("폴더 {rel} {mode:o}"));
        }
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                scan_tree(home, &e.path(), w);
            }
        }
    } else if md.len() > 0 {
        w.content_seen += 1;
        if mode & !0o600 != 0 {
            w.bad.insert(format!("파일 {rel} {mode:o}"));
        }
    }
}

/// 대상 쪽 전부: 최종 경로 `.claude/skills/codemap` 과 작업 폴더 `.claude/.dotskills-tmp-*`(staging · backup).
fn scan_all(fx: &Fx, w: &mut Watch) {
    scan_tree(&fx.home, &fx.skills().join("codemap"), w);
    if let Ok(rd) = std::fs::read_dir(fx.claude()) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with(".dotskills-tmp") {
                scan_tree(&fx.home, &e.path(), w);
            }
        }
    }
}

/// 실행하는 동안 감시 스레드가 대상 트리를 쉬지 않고 훑는다. 각 단계 뒤(`after-*`)에 30ms 쉬어 최종 상태도 관찰 시간을 준다.
fn watched_run(fx: &Fx, plan: &SkillPlan, fail_after_update: bool) -> (Result<SkillRun, ApplyError>, Watch) {
    let stop = AtomicBool::new(false);
    std::thread::scope(|s| {
        let h = s.spawn(|| {
            let mut w = Watch::default();
            while !stop.load(AtomicOrdering::Relaxed) {
                scan_all(fx, &mut w);
            }
            let mut last = Watch::default();
            scan_all(fx, &mut last);
            w.bad.extend(last.bad);
            w
        });
        let fp = |phase: &str, _p: &Path| -> io::Result<()> {
            if phase.starts_with("after-") {
                std::thread::sleep(Duration::from_millis(30));
                if fail_after_update && phase == "after-update" {
                    return Err(io::Error::other("주입된 실패"));
                }
            }
            Ok(())
        };
        let r = run_plan(plan, Some(&fp));
        stop.store(true, AtomicOrdering::Relaxed);
        (r, h.join().expect("감시 스레드 패닉"))
    })
}

/// 소스 codemap: 폴더 0700 · 파일 0600, 비밀 문자열이 든 작은 파일 40개와 64 MiB 큰 파일 하나. `old` 이면 낡은 대상(1.9.0, 같은 제한 권한)을 둔다.
fn secret_fx(tag: &str, old: bool) -> Fx {
    let fx = Fx::bare(tag);
    let d = fx.repo.join("skills/codemap");
    for i in 0..40 {
        write_text(&d.join(format!("data/f{i:02}.txt")), &format!("{SECRET} {i}\n"));
    }
    let line = format!("{SECRET}-padding-0123456789abcdef\n");
    write_text(&d.join("data/zzz-big.txt"), &line.repeat(BIG / line.len()));
    chmod_tree(&d, 0o700, 0o600);
    if old {
        let o = fx.skills().join("codemap");
        skill_at(&o, "codemap", "옛 codemap", Some("1.9.0"));
        write_text(&o.join("scripts/old.mjs"), "옛 파일\n");
        chmod_tree(&o, 0o700, 0o600);
    }
    fx
}

/// kind: "install" 설치 · "update" 갱신(덮어쓰기) · "fail" 갱신 뒤 `after-update` 실패 주입.
fn expose_case(tag: &str, kind: &str, fails: &mut Vec<String>) {
    let fx = secret_fx(tag, kind != "install");
    let _clean = Cleanup(fx.root.clone());
    let plan = match fx.plan() {
        Ok(p) => p,
        Err(e) => return fails.push(format!("[{tag}] 계획 실패: {e}")),
    };
    let want = if kind == "install" { "install-skill codemap" } else { "update-skill codemap" };
    if !plan.actions.iter().any(|a| a == want) {
        return fails.push(format!("[{tag}] 계획에 {want} 가 없다: {:?}", plan.actions));
    }
    let (res, w) = watched_run(&fx, &plan, kind == "fail");
    match (kind, res) {
        ("fail", Ok(run)) => {
            fails.push(format!("[{tag}] 실패를 주입했는데 성공했다"));
            commit(run);
        }
        ("fail", Err(e)) => {
            if e.code != "apply-failed" {
                fails.push(format!("[{tag}] 실패 코드가 apply-failed 가 아니다: {} {}", e.code, e.message));
            }
        }
        (_, Err(e)) => fails.push(format!("[{tag}] 실행 실패: {} {}", e.code, e.message)),
        (_, Ok(run)) => commit(run),
    }
    if w.content_seen == 0 {
        fails.push(format!("[{tag}] 복사하는 동안 내용 있는 파일을 한 번도 못 봤다(관찰 실패)"));
    }
    for b in &w.bad {
        fails.push(format!("[{tag}] 복사 도중 소스(폴더 0700 · 파일 0600)보다 넓게 노출: {b}"));
    }
}

/// 현재 프로세스의 umask 로 설치 · 갱신 · 실패 경로를 모두 돈다. 이 프로세스에서는 umask 를 바꾸지 않는다.
fn exposure_run(prefix: &str) -> Vec<String> {
    let mut fails = Vec::new();
    for kind in ["install", "update", "fail"] {
        expose_case(&format!("{prefix}-{kind}"), kind, &mut fails);
    }
    fails
}

/// 시험 실행 파일을 umask 000 · 022 서브프로세스로 다시 띄워 `exposure_child_run` 을 돌린다.
/// 복사 도중 대상 쪽(staging · backup · 최종 경로)에 내용이 든 파일이 소스 모드(0600)보다, 폴더가 0700 보다 넓게 보인 적이 없어야 한다.
#[test]
fn copy_never_exposes_content_beyond_final_mode() {
    let exe = std::env::current_exe().expect("current_exe");
    for u in ["0000", "0022"] {
        let o = Command::new("sh")
            .args(["-c", "umask \"$1\" && shift && exec \"$@\"", "sh", u])
            .arg(&exe)
            .args(["--exact", &common::test_path(module_path!(), "exposure_child_run"), "--nocapture", "--test-threads=1"])
            .output()
            .expect("sh");
        let (out, err) = (String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
        assert!(o.status.success(), "umask {u}: 자식 시험 실패\n{out}\n{err}");
        assert!(out.contains(&format!("EXPOSURE_CHILD umask={u} ok")), "umask {u}: 자식이 실제로 돌지 않았다\n{out}\n{err}");
        assert!(out.contains("1 passed"), "umask {u}: 자식 시험 이름이 맞지 않는다\n{out}");
    }
}

/// `copy_never_exposes_content_beyond_final_mode` 가 서브프로세스로 부르는 시험이다(보통 실행에서는 평범한 umask 로 한 번 더 돈다).
#[test]
fn exposure_child_run() {
    let probe = common::sandbox("mode2-probe").join("probe");
    std::fs::create_dir(&probe).unwrap();
    let mask = 0o777 & !(std::fs::metadata(&probe).unwrap().mode() & 0o777);
    let fails = exposure_run(&format!("m2-exp{mask:04o}"));
    assert!(fails.is_empty(), "{}건 실패(umask {mask:04o}):\n{}", fails.len(), fails.join("\n"));
    println!("EXPOSURE_CHILD umask={mask:04o} ok");
}

// ---------------------------------------------------------------- 2. 소스 최상위 폴더 0500 / 0550

/// kind: "content" 내용이 다른 갱신(낡은 대상) · "mode" 내용은 같고 최상위 모드만 다른 갱신. `inject` 이면 `after-update` 실패 주입 뒤 자동 되돌림을 본다.
fn root_case(kind: &str, root_mode: u32, inject: bool, fails: &mut Vec<String>) {
    let tag = format!("m2-root-{kind}-{root_mode:o}-{}", if inject { "fail" } else { "ok" });
    let fx = if kind == "content" {
        Fx::new(&tag)
    } else {
        let fx = Fx::bare(&tag);
        commit(run_plan(&fx.plan_ok(), None).unwrap_or_else(|e| panic!("준비 설치 실패: {e}")));
        // 설치된 모드는 umask 를 따르므로, 시험할 모드와 언제나 다르도록 직접 정한다.
        chmod(&fx.skills().join("codemap"), 0o755);
        fx
    };
    let _clean = Cleanup(fx.root.clone());
    let src = fx.repo.join("skills/codemap");
    let dest = fx.skills().join("codemap");
    chmod(&src, root_mode);
    if kind == "mode" {
        assert_ne!(mode_of(&dest), mode_of(&src), "[{tag}] 준비한 두 폴더의 모드가 같다");
    }
    let (before_modes, before_tree) = (modes(&fx.skills()), fx.home_tree());
    let plan = match fx.plan() {
        Ok(p) => p,
        Err(e) => return fails.push(format!("[{tag}] 계획 실패: {e}")),
    };
    if !plan.actions.iter().any(|a| a == "update-skill codemap") {
        return fails.push(format!("[{tag}] 계획에 update-skill codemap 이 없다: {:?}", plan.actions));
    }
    if inject {
        let hit = std::cell::Cell::new(false);
        let fp = |phase: &str, _p: &Path| -> io::Result<()> {
            if phase == "after-update" {
                hit.set(true);
                Err(io::Error::other("주입된 실패"))
            } else {
                Ok(())
            }
        };
        match run_plan(&plan, Some(&fp)) {
            Ok(run) => {
                fails.push(format!("[{tag}] 실패를 주입했는데 성공했다"));
                commit(run);
            }
            Err(e) => {
                if e.code != "apply-failed" {
                    fails.push(format!("[{tag}] 실패 코드가 apply-failed 가 아니다: {}", e.code));
                }
                if !hit.get() {
                    fails.push(format!("[{tag}] 갱신 본작업이 after-update 까지 가지 못했다(그 전에 실패): {}", e.message));
                }
            }
        }
        if modes(&fx.skills()) != before_modes {
            fails.push(format!("[{tag}] 자동 되돌림 뒤 권한이 시작과 다르다"));
        }
        if fx.home_tree() != before_tree {
            fails.push(format!("[{tag}] 자동 되돌림 뒤 내용이 시작과 다르다"));
        }
        if has_tmp_leftover(&fx.home) {
            fails.push(format!("[{tag}] 임시 항목이 남았다"));
        }
        return;
    }
    let run = match run_plan(&plan, None) {
        Ok(r) => r,
        Err(e) => return fails.push(format!("[{tag}] 갱신 실패(소스 최상위 {root_mode:o}): {} {}", e.code, e.message)),
    };
    let got = mode_of(&dest);
    if got != root_mode {
        fails.push(format!("[{tag}] 대상 최상위 폴더가 {got:o} 다(소스 모드 {root_mode:o} 여야 한다)"));
    }
    if std::fs::read(dest.join("SKILL.md")).ok() != std::fs::read(src.join("SKILL.md")).ok() {
        fails.push(format!("[{tag}] 갱신 뒤 SKILL.md 가 소스와 다르다"));
    }
    if let Err(e) = rollback(run) {
        return fails.push(format!("[{tag}] rollback 실패: {} {}", e.code, e.message));
    }
    if modes(&fx.skills()) != before_modes {
        fails.push(format!("[{tag}] rollback 뒤 권한이 원래와 다르다"));
    }
    if fx.home_tree() != before_tree {
        fails.push(format!("[{tag}] rollback 뒤 내용이 원래와 다르다"));
    }
    if has_tmp_leftover(&fx.home) {
        fails.push(format!("[{tag}] rollback 뒤 임시 항목이 남았다"));
    }
}

/// 소스 스킬 최상위 폴더가 0500 · 0550 이어도 갱신(내용 · 모드만)이 성공하고, 대상 최상위가 소스 모드로 끝나며, `rollback` 과 실패 주입 뒤 자동 되돌림이 시작 상태로 돌린다.
/// 대조군: 소스 0700 은 현행에서도 성공한다.
#[test]
fn restrictive_source_root_still_updates() {
    let mut fails = Vec::new();
    for kind in ["content", "mode"] {
        for root_mode in [0o500u32, 0o550, 0o700] {
            for inject in [false, true] {
                root_case(kind, root_mode, inject, &mut fails);
            }
        }
    }
    assert!(fails.is_empty(), "{}건 실패:\n{}", fails.len(), fails.join("\n"));
}

/// 기본 모드가 이미 0700 인 umask 077 에서도 모드 변경 사례가 두 폴더를 다르게 준비한다.
#[test]
fn mode_change_cases_do_not_depend_on_the_umask() {
    for umask in ["022", "077"] {
        let out = Command::new("sh")
            .args(["-c", &format!("umask {umask}; exec \"$0\" --exact skills_mode2::restrictive_source_root_still_updates")])
            .arg(std::env::current_exe().unwrap())
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && text.contains("1 passed"), "umask {umask}: {text}");
    }
}

// ---------------------------------------------------------------- 3. 계획 뒤 권한 변경 · 사후 불일치

/// 설치된 codemap(소스와 같은 내용, `scripts` 0755 · `scripts/map.mjs` 0755)을 소스 버전 2.1.0 으로 올려 `update-skill codemap` 한 건을 계획한다.
fn update_fx(tag: &str) -> (Fx, SkillPlan) {
    let fx = Fx::bare(tag);
    let src = fx.repo.join("skills/codemap");
    chmod(&src.join("scripts"), 0o755);
    chmod(&src.join("scripts/map.mjs"), 0o755);
    commit(run_plan(&fx.plan_ok(), None).unwrap_or_else(|e| panic!("준비 설치 실패: {e}")));
    write_text(&src.join(".claude-plugin/plugin.json"), "{ \"name\": \"codemap\", \"version\": \"2.1.0\" }");
    write_text(&src.join("SKILL.md"), "---\nname: codemap\ndescription: 새 본문\n---\n새 본문 codemap\n");
    let plan = fx.plan_ok();
    assert_eq!(plan.actions, vec!["update-skill codemap".to_owned()], "시험 준비");
    (fx, plan)
}

/// 실행이 `apply-failed` 로 끝나야 한다. 성공이면 실패로 적고 확정한다.
fn expect_apply_failed(tag: &str, res: Result<SkillRun, ApplyError>, fails: &mut Vec<String>) {
    match res {
        Ok(run) => {
            fails.push(format!("[{tag}] 성공을 반환했다(apply-failed 여야 한다)"));
            commit(run);
        }
        Err(e) => {
            if e.code != "apply-failed" {
                fails.push(format!("[{tag}] 실패 코드가 apply-failed 가 아니다: {} {}", e.code, e.message));
            }
        }
    }
}

fn expect_unchanged(tag: &str, fx: &Fx, before: &(Modes, Tree), fails: &mut Vec<String>) {
    if modes(&fx.skills()) != before.0 {
        fails.push(format!("[{tag}] 권한이 실행 전과 다르다"));
    }
    if fx.home_tree() != before.1 {
        fails.push(format!("[{tag}] 내용이 실행 전과 다르다"));
    }
    if has_tmp_leftover(&fx.home) {
        fails.push(format!("[{tag}] 임시 항목이 남았다"));
    }
}

/// 계획 뒤 권한이 바뀌거나 갱신 직후 대상이 기대 모드와 어긋나면 `apply-failed` 이고 홈은 실행 전 그대로다. 대조군(변경 없음)은 성공한다.
#[test]
fn mode_drift_between_plan_and_run_is_detected() {
    let mut fails = Vec::new();

    // ① 계획 뒤 대상 파일을 0755 → 0600 으로 좁힘: 덮어쓰지 않는다.
    {
        let (fx, plan) = update_fx("m2-drift1");
        let _c = Cleanup(fx.root.clone());
        let dest = fx.skills().join("codemap");
        chmod(&dest.join("scripts/map.mjs"), 0o600);
        let before = (modes(&fx.skills()), fx.home_tree());
        expect_apply_failed("① 대상 파일 좁힘", run_plan(&plan, None), &mut fails);
        if mode_of(&dest.join("scripts/map.mjs")) != 0o600 {
            fails.push("[① 대상 파일 좁힘] 대상이 0600 그대로가 아니다(덮어썼다)".to_owned());
        }
        expect_unchanged("① 대상 파일 좁힘", &fx, &before, &mut fails);
    }

    // ② 계획 뒤 소스를 0755 → 0777 로 바꿈(설치 계획): 설치하지 않는다.
    {
        let fx = Fx::bare("m2-drift2");
        let _c = Cleanup(fx.root.clone());
        let src = fx.repo.join("skills/codemap");
        chmod(&src.join("scripts"), 0o755);
        chmod(&src.join("scripts/map.mjs"), 0o755);
        let plan = fx.plan_ok();
        chmod(&src.join("scripts/map.mjs"), 0o777);
        let before = ((), fx.home_tree());
        expect_apply_failed("② 소스 파일 넓힘", run_plan(&plan, None), &mut fails);
        if fx.skills().join("codemap").exists() {
            fails.push("[② 소스 파일 넓힘] 대상이 설치됐다".to_owned());
        }
        if fx.home_tree() != before.1 || has_tmp_leftover(&fx.home) {
            fails.push("[② 소스 파일 넓힘] 홈이 실행 전과 다르다".to_owned());
        }
    }

    // ③ `after-update` 훅에서 대상 파일을 0600 으로 바꿈: 성공을 반환하지 않고 원복한다.
    {
        let (fx, plan) = update_fx("m2-drift3");
        let _c = Cleanup(fx.root.clone());
        let before = (modes(&fx.skills()), fx.home_tree());
        let fp = |phase: &str, p: &Path| -> io::Result<()> {
            if phase == "after-update" {
                std::fs::set_permissions(p.join("scripts/map.mjs"), std::fs::Permissions::from_mode(0o600))?;
            }
            Ok(())
        };
        expect_apply_failed("③ 사후 파일 불일치", run_plan(&plan, Some(&fp)), &mut fails);
        expect_unchanged("③ 사후 파일 불일치", &fx, &before, &mut fails);
    }

    // ⑤ 모드가 바뀐 폴더(설치 계획): 계획 뒤 소스 폴더 `scripts` 를 0755 → 0777 로 바꿈.
    {
        let fx = Fx::bare("m2-drift5");
        let _c = Cleanup(fx.root.clone());
        let src = fx.repo.join("skills/codemap");
        chmod(&src.join("scripts"), 0o755);
        let plan = fx.plan_ok();
        chmod(&src.join("scripts"), 0o777);
        let tree_before = fx.home_tree();
        expect_apply_failed("⑤ 소스 폴더 넓힘", run_plan(&plan, None), &mut fails);
        if fx.skills().join("codemap").exists() {
            fails.push("[⑤ 소스 폴더 넓힘] 대상이 설치됐다".to_owned());
        }
        if fx.home_tree() != tree_before || has_tmp_leftover(&fx.home) {
            fails.push("[⑤ 소스 폴더 넓힘] 홈이 실행 전과 다르다".to_owned());
        }
    }

    // ⑥ 모드가 바뀐 폴더(갱신 계획): 계획 뒤 대상 폴더 `scripts` 를 0755 → 0700 으로 좁힘.
    {
        let (fx, plan) = update_fx("m2-drift6");
        let _c = Cleanup(fx.root.clone());
        let dest = fx.skills().join("codemap");
        chmod(&dest.join("scripts"), 0o700);
        let before = (modes(&fx.skills()), fx.home_tree());
        expect_apply_failed("⑥ 대상 폴더 좁힘", run_plan(&plan, None), &mut fails);
        if mode_of(&dest.join("scripts")) != 0o700 {
            fails.push("[⑥ 대상 폴더 좁힘] 대상 폴더가 0700 그대로가 아니다".to_owned());
        }
        expect_unchanged("⑥ 대상 폴더 좁힘", &fx, &before, &mut fails);
    }

    // ④ 대조군: 변경이 없으면 성공하고 소스 모드로 끝난다(현행 PASS).
    {
        let (fx, plan) = update_fx("m2-drift4");
        let _c = Cleanup(fx.root.clone());
        match run_plan(&plan, None) {
            Ok(run) => commit(run),
            Err(e) => fails.push(format!("[④ 대조군] 변경 없는 갱신이 실패했다: {} {}", e.code, e.message)),
        }
        let dest = fx.skills().join("codemap");
        if mode_of(&dest.join("scripts/map.mjs")) != 0o755 || mode_of(&dest.join("scripts")) != 0o755 {
            fails.push("[④ 대조군] 갱신 뒤 권한이 소스(0755)와 다르다".to_owned());
        }
        if !fx.plan_ok().actions.is_empty() {
            fails.push("[④ 대조군] 갱신 뒤에도 할 일이 남았다".to_owned());
        }
    }
    {
        let fx = Fx::bare("m2-drift4i");
        let _c = Cleanup(fx.root.clone());
        let plan = fx.plan_ok();
        match run_plan(&plan, None) {
            Ok(run) => commit(run),
            Err(e) => fails.push(format!("[④ 대조군 설치] 변경 없는 설치가 실패했다: {} {}", e.code, e.message)),
        }
        if !fx.plan_ok().actions.is_empty() {
            fails.push("[④ 대조군 설치] 설치 뒤에도 할 일이 남았다".to_owned());
        }
    }

    assert!(fails.is_empty(), "{}건 실패:\n{}", fails.len(), fails.join("\n"));
}
