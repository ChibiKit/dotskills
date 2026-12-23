// ds11a2m 계약 시험 보충(GPT 3회차 검수 반례, 4회차용): 복구 실패 · 폴더 생성 직후 chmod 실패에서 유일한 옛 사본을 지키고 빈 폴더를 남기지 않는다.
// 우리 환경에서는 실제 chmod · rename 실패를 만들 수 없으므로 `run_plan_faults` · `rollback_faults` 의 FaultHook(별도 통로)으로 주입한다.
// FaultHook 이름: `chmod-moved`(이동 직후 원래 모드 복원 chmod 직전, 경로 = 이동 후 위치) · `undo-move`(그 chmod 가 실패한 뒤 되돌리는 역방향 rename 직전, 같은 경로)
// · `chmod-new-dir`(`private_dir` 가 폴더를 만든 직후 chmod 직전, 경로 = 만든 폴더). 기존 `Failpoint` 와 기존 시험은 그대로다.
// 기존 시험 파일과 skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다. 유닉스 전용이다.
// 임시 트리는 끝나거나 패닉해도 `chmod -R u+rwx` 에 해당하는 풀기 뒤 지운다. 실패 표기는 mode1 · mode3 와 같다: 실행 실패는 `ApplyError.code == "apply-failed"`.
#![cfg(unix)]
mod common;
mod skills_common;

#[allow(unused_imports)]
use dotskills::host::claude_apply::skills::*;
#[allow(unused_imports)]
use dotskills::host::claude_apply::ApplyError;
#[allow(unused_imports)]
use skills_common::*;
use std::collections::BTreeMap;
use std::io;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// 상대 경로(루트는 빈 문자열) → 권한 비트 `mode & 0o7777`. 링크는 키 끝 `@`, 값 0(따라가지 않는다).
type Modes = BTreeMap<String, u32>;

fn chmod(p: &Path, mode: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap_or_else(|e| panic!("chmod {mode:o} {}: {e}", p.display()));
}

fn mode_of(p: &Path) -> Option<u32> {
    std::fs::symlink_metadata(p).ok().map(|m| m.mode() & 0o7777)
}

fn modes(root: &Path) -> Modes {
    fn walk(base: &Path, d: &Path, out: &mut Modes) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd {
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
    out.insert(String::new(), mode_of(root).unwrap_or(0));
    walk(root, root, &mut out);
    out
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

/// `names` 중 하나의 FaultHook 이름이고 경로 끝이 `file` 이면 그 작업을 실패시킨다(오류 문자열에 경로를 넣지 않는다).
fn inject(names: &'static [&'static str], file: &'static str) -> impl Fn(&str, &Path) -> io::Result<()> {
    move |n, p| {
        if names.contains(&n) && p.file_name().is_some_and(|f| f == file) {
            Err(io::Error::other(format!("주입-{n}")))
        } else {
            Ok(())
        }
    }
}

const BOTH: &[&str] = &["chmod-moved", "undo-move"];
const CHMOD_ONLY: &[&str] = &["chmod-moved"];
const NEW_DIR: &[&str] = &["chmod-new-dir"];

fn has_action(plan: &SkillPlan, want: &str) -> bool {
    plan.actions.iter().any(|a| a == want)
}

/// 시작 상태와 같은지(홈 트리 · 모든 모드 · 임시 항목 없음)를 `out` 에 보탠다.
fn check_restored(fx: &Fx, label: &str, bt: &Tree, bm: &Modes, out: &mut Vec<String>) {
    if has_tmp_leftover(&fx.home) {
        out.push(format!("[{label}] 임시 항목이 남았다"));
    }
    if &fx.home_tree() != bt {
        out.push(format!("[{label}] 홈 트리가 시작과 다르다"));
    }
    let m = modes(&fx.home);
    if &m != bm {
        let diff: Vec<String> = bm
            .iter()
            .filter(|(k, v)| m.get(*k) != Some(*v))
            .map(|(k, v)| format!("{k:?} {v:o}→{:?}", m.get(k).map(|x| format!("{x:o}"))))
            .collect();
        out.push(format!("[{label}] 모드가 시작과 다르다: {diff:?}"));
    }
}

/// 실패 결과를 꺼낸다: 성공이면 문제를 보탠다. 코드가 apply-failed 인지, 주입한 실패인지도 본다.
fn expect_apply_failed(res: Result<SkillRun, ApplyError>, label: &str, out: &mut Vec<String>) -> Option<ApplyError> {
    match res {
        Ok(r) => {
            out.push(format!("[{label}] 주입했는데 성공했다"));
            commit(r);
            None
        }
        Err(e) => {
            if e.code != "apply-failed" {
                out.push(format!("[{label}] 실패 코드 {} (apply-failed 여야 한다): {}", e.code, e.message));
            }
            if !e.message.contains("주입") {
                out.push(format!("[{label}] 주입한 실패가 아니다(권한 오류 등): {} {}", e.code, e.message));
            }
            Some(e)
        }
    }
}

/// 옛 트리가 `p` 에 온전한가.
fn holds(p: &Path, want: &CompareTree) -> bool {
    comparison_tree(p).is_ok_and(|t| &t == want)
}

// ---------------------------------------------------------------- 1. 갱신: 이동 뒤 chmod 실패 + 되돌림 rename 실패

#[test]
fn update_move_chmod_and_undo_failure_keeps_only_old_copy() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550] {
        let label = format!("{rm:o}");
        let fx = Fx::new(&format!("mode4-t1-{rm:o}"));
        let _c = Cleanup(fx.root.clone());
        let dest = fx.skills().join("codemap");
        let want = comparison_tree(&dest).unwrap();
        chmod(&dest, rm);
        let plan = fx.plan_ok();
        if !has_action(&plan, "update-skill codemap") {
            all.push(format!("[{label}] update-skill codemap 이 계획에 없다: {:?}", plan.actions));
            continue;
        }
        let tmp = fx.claude().join(".dotskills-tmp-0");
        let backup = tmp.join("backup-0");
        let fault = inject(BOTH, "backup-0");
        let Some(e) = expect_apply_failed(run_plan_faults(&plan, None, Some(&fault)), &label, &mut all) else { continue };
        let backup_s = backup.to_string_lossy().into_owned();
        if !e.message.contains(&backup_s) {
            all.push(format!("[{label}] 오류에 옛 사본 경로 {backup_s} 가 없다: {}", e.message));
        }
        if !holds(&backup, &want) && !holds(&dest, &want) {
            all.push(format!("[{label}] 옛 트리가 backup-0 에도 대상 원위치에도 온전히 없다(유일한 옛 사본이 사라졌다)"));
        }
        if !tmp.exists() {
            all.push(format!("[{label}] 임시 폴더 .dotskills-tmp-0 이 지워졌다"));
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 2. 대조군: chmod 만 실패하면 전부 복원

#[test]
fn update_move_chmod_only_failure_restores_everything() {
    let mut all = Vec::new();
    for (kind, name) in [("update", "codemap"), ("archive", "heretic")] {
        for rm in [0o500u32, 0o550] {
            let label = format!("{kind}/{rm:o}");
            let fx = Fx::new(&format!("mode4-t2-{kind}-{rm:o}"));
            let _c = Cleanup(fx.root.clone());
            chmod(&fx.skills().join(name), rm);
            let plan = fx.plan_ok();
            if !has_action(&plan, &format!("{kind}-skill {name}")) {
                all.push(format!("[{label}] {kind}-skill {name} 이 계획에 없다: {:?}", plan.actions));
                continue;
            }
            let (bt, bm) = (fx.home_tree(), modes(&fx.home));
            // 갱신은 백업 이동(backup-0), 보관은 보관 폴더로의 이동만 실패시킨다.
            let file = if kind == "update" { "backup-0" } else { name };
            let fault = inject(CHMOD_ONLY, file);
            let _ = expect_apply_failed(run_plan_faults(&plan, None, Some(&fault)), &label, &mut all);
            check_restored(&fx, &label, &bt, &bm, &mut all);
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 3. 보관: 이동 뒤 chmod 실패 + 되돌림 실패

#[test]
fn archive_move_chmod_and_undo_failure_reports_archive_path() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550] {
        let label = format!("{rm:o}");
        let fx = Fx::new(&format!("mode4-t3-{rm:o}"));
        let _c = Cleanup(fx.root.clone());
        let src = fx.skills().join("heretic");
        let want = comparison_tree(&src).unwrap();
        chmod(&src, rm);
        let plan = fx.plan_ok();
        let Some(to) = plan.steps.iter().find_map(|s| match s {
            SkillStep::Archive { folder, to, .. } if folder == "heretic" => Some(to.clone()),
            _ => None,
        }) else {
            all.push(format!("[{label}] archive-skill heretic 이 계획에 없다: {:?}", plan.actions));
            continue;
        };
        let fault = inject(BOTH, "heretic");
        let Some(e) = expect_apply_failed(run_plan_faults(&plan, None, Some(&fault)), &label, &mut all) else { continue };
        let to_s = to.to_string_lossy().into_owned();
        if !e.message.contains(&to_s) {
            all.push(format!("[{label}] 오류에 보관 경로 {to_s} 가 없다: {}", e.message));
        }
        if !holds(&to, &want) {
            all.push(format!("[{label}] 보관 경로에 옛 트리가 온전히 없다"));
        }
        // 앞서 끝난 갱신(codemap)은 되돌아가 있어야 한다.
        match std::fs::read_to_string(fx.skills().join("codemap/SKILL.md")) {
            Ok(s) if s.contains("옛 codemap") => {}
            other => all.push(format!("[{label}] codemap 이 옛 내용으로 되돌아가 있지 않다 {:?}", other.map(|s| s.len()))),
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 4. 갱신 되돌림(rollback) 중 이동 · 되돌림 실패

#[test]
fn update_rollback_move_failures_keep_old_copy() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550] {
        let label = format!("{rm:o}");
        let fx = Fx::new(&format!("mode4-t4-{rm:o}"));
        let _c = Cleanup(fx.root.clone());
        let dest = fx.skills().join("codemap");
        let want = comparison_tree(&dest).unwrap();
        chmod(&dest, rm);
        let plan = fx.plan_ok();
        if !has_action(&plan, "update-skill codemap") {
            all.push(format!("[{label}] update-skill codemap 이 계획에 없다: {:?}", plan.actions));
            continue;
        }
        let run = match run_plan_faults(&plan, None, None) {
            Ok(r) => r,
            Err(e) => {
                all.push(format!("[{label}] 정상 실행 실패 {} {}", e.code, e.message));
                continue;
            }
        };
        let tmp = fx.claude().join(".dotskills-tmp-0");
        let backup = tmp.join("backup-0");
        let fault = inject(BOTH, "codemap");
        match rollback_faults(run, Some(&fault)) {
            Ok(()) => all.push(format!("[{label}] 주입했는데 rollback 이 성공했다")),
            Err(e) => {
                let named: Vec<&PathBuf> = [&dest, &backup].into_iter().filter(|p| e.message.contains(p.to_string_lossy().as_ref())).collect();
                if !named.iter().any(|p| holds(p, &want)) {
                    all.push(format!("[{label}] 오류가 알려 준 경로({named:?}) 중 옛 트리가 온전한 곳이 없다: {}", e.message));
                }
                if !tmp.exists() {
                    all.push(format!("[{label}] 임시 폴더 .dotskills-tmp-0 이 지워졌다"));
                }
            }
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 5. 보관 되돌림(rollback) 중 이동 · 되돌림 실패

#[test]
fn archive_rollback_move_failures_keep_old_copy() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550] {
        let label = format!("{rm:o}");
        let fx = Fx::new(&format!("mode4-t5-{rm:o}"));
        let _c = Cleanup(fx.root.clone());
        let src = fx.skills().join("heretic");
        let want = comparison_tree(&src).unwrap();
        chmod(&src, rm);
        let plan = fx.plan_ok();
        let Some(to) = plan.steps.iter().find_map(|s| match s {
            SkillStep::Archive { folder, to, .. } if folder == "heretic" => Some(to.clone()),
            _ => None,
        }) else {
            all.push(format!("[{label}] archive-skill heretic 이 계획에 없다: {:?}", plan.actions));
            continue;
        };
        let run = match run_plan_faults(&plan, None, None) {
            Ok(r) => r,
            Err(e) => {
                all.push(format!("[{label}] 정상 실행 실패 {} {}", e.code, e.message));
                continue;
            }
        };
        let fault = inject(BOTH, "heretic");
        match rollback_faults(run, Some(&fault)) {
            Ok(()) => all.push(format!("[{label}] 주입했는데 rollback 이 성공했다")),
            Err(e) => {
                let named: Vec<&PathBuf> = [&src, &to].into_iter().filter(|p| e.message.contains(p.to_string_lossy().as_ref())).collect();
                if !named.iter().any(|p| holds(p, &want)) {
                    all.push(format!("[{label}] 오류가 알려 준 경로({named:?}) 중 옛 트리가 온전한 곳이 없다: {}", e.message));
                }
            }
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 6. 설치: 폴더 생성 직후 chmod 실패

#[test]
fn new_dir_chmod_failure_leaves_no_residue_on_install() {
    let mut all = Vec::new();
    let fx = Fx::bare("mode4-t6");
    let _c = Cleanup(fx.root.clone());
    let plan = fx.plan_ok();
    if !has_action(&plan, "install-skill codemap") {
        panic!("install-skill codemap 이 계획에 없다: {:?}", plan.actions);
    }
    let (bt, bm) = (fx.home_tree(), modes(&fx.home));
    let dest = fx.skills().join("codemap");
    let fault = inject(NEW_DIR, "codemap");
    let _ = expect_apply_failed(run_plan_faults(&plan, None, Some(&fault)), "install", &mut all);
    if dest.exists() {
        all.push("실패한 설치 폴더 skills/codemap 이 남았다".to_string());
    }
    check_restored(&fx, "install", &bt, &bm, &mut all);
    // 같은 입력으로 다시 계획하면 막히지 않고 install-skill 이 나오고, 실행이 성공한다.
    match fx.plan() {
        Err(e) => all.push(format!("재계획이 막혔다 {} {} {:?}", e.code, e.message, e.diff)),
        Ok(p) => {
            if !has_action(&p, "install-skill codemap") {
                all.push(format!("재계획에 install-skill codemap 이 없다: {:?}", p.actions));
            }
            match run_plan(&p, None) {
                Ok(r) => {
                    commit(r);
                    if !fx.skills().join("codemap/SKILL.md").is_file() {
                        all.push("재시도 뒤 skills/codemap/SKILL.md 가 없다".to_string());
                    }
                }
                Err(e) => all.push(format!("재시도 실행 실패 {} {}", e.code, e.message)),
            }
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 7. 갱신: 임시 폴더 · 스테이징 폴더 생성 직후 chmod 실패

#[test]
fn new_dir_chmod_failure_leaves_no_residue_on_update_staging() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550, 0o700] {
        for file in [".dotskills-tmp-0", "stage-0"] {
            let label = format!("{rm:o}/{file}");
            let fx = Fx::new(&format!("mode4-t7-{rm:o}-{}", file.trim_start_matches('.')));
            let _c = Cleanup(fx.root.clone());
            let dest = fx.skills().join("codemap");
            chmod(&dest, rm);
            let plan = fx.plan_ok();
            if !has_action(&plan, "update-skill codemap") {
                all.push(format!("[{label}] update-skill codemap 이 계획에 없다: {:?}", plan.actions));
                continue;
            }
            let (bt, bm) = (fx.home_tree(), modes(&fx.home));
            let fault = inject(NEW_DIR, file);
            let _ = expect_apply_failed(run_plan_faults(&plan, None, Some(&fault)), &label, &mut all);
            check_restored(&fx, &label, &bt, &bm, &mut all);
            match std::fs::read_to_string(dest.join("SKILL.md")) {
                Ok(s) if s.contains("옛 codemap") => {}
                other => all.push(format!("[{label}] 대상 내용이 옛 것이 아니다 {:?}", other.map(|s| s.len()))),
            }
            if mode_of(&dest) != Some(rm) {
                all.push(format!("[{label}] 대상 루트 모드 {:?} (원래 {rm:o})", mode_of(&dest).map(|m| format!("{m:o}"))));
            }
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}
