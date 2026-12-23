// ds11a2m 계약 시험 보충(Claude 2회차 검수 반례, 3회차용): 대상 · 보관 대상의 최상위 폴더가 0500/0550 일 때 갱신 · 보관 · 되돌림.
// 리눅스에서 디렉터리를 다른 부모로 rename 하려면 그 디렉터리 자신에 쓰기 권한이 필요하다(`..` 갱신). 소스 0500/0550 을 대상에 재현하게 되면 그다음 갱신 · 보관이 깨진다.
// 기존 시험 파일(mode1 · mode2 포함)과 skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다. 유닉스 전용이다.
// 임시 트리는 끝나거나 패닉해도 `chmod -R u+rwx` 에 해당하는 풀기 뒤 지운다. 실패 표기는 mode1 · hold3 와 같다: 실행 실패는 `ApplyError.code == "apply-failed"`.
#![cfg(unix)]
mod common;
mod skills_common;

#[allow(unused_imports)]
use dotskills::host::claude_apply::skills::*;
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

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Commit,
    Rollback,
    Fail,
}

const MODES: [Mode; 3] = [Mode::Commit, Mode::Rollback, Mode::Fail];

/// 계획을 실행하고 `mode` 에 따라 확정 · 되돌림 · 실패 주입(`phase` 단계의 `name` 으로 끝나는 경로에서)한다. 문제 목록을 돌려준다(비면 통과).
fn run_mode(plan: &SkillPlan, mode: Mode, phase: &str, name: &str) -> Vec<String> {
    let mut out = Vec::new();
    match mode {
        Mode::Fail => {
            let fp = |ph: &str, p: &Path| -> io::Result<()> {
                if ph == phase && p.file_name().is_some_and(|n| n == name) {
                    Err(io::Error::other("주입"))
                } else {
                    Ok(())
                }
            };
            match run_plan(plan, Some(&fp)) {
                Ok(r) => {
                    out.push("주입했는데 성공했다".to_string());
                    commit(r);
                }
                Err(e) => {
                    if e.code != "apply-failed" {
                        out.push(format!("실패 코드 {} (apply-failed 여야 한다): {}", e.code, e.message));
                    }
                    if !e.message.contains("주입") {
                        out.push(format!("주입한 실패가 아니다(권한 오류 등): {} {}", e.code, e.message));
                    }
                }
            }
        }
        Mode::Commit => match run_plan(plan, None) {
            Err(e) => out.push(format!("실행 실패 {} {}", e.code, e.message)),
            Ok(r) => commit(r),
        },
        Mode::Rollback => match run_plan(plan, None) {
            Err(e) => out.push(format!("실행 실패 {} {}", e.code, e.message)),
            Ok(r) => {
                if let Err(e) = rollback(r) {
                    out.push(format!("rollback 실패 {} {}", e.code, e.message));
                }
            }
        },
    }
    out
}

fn check(fx: &Fx, label: &str, mode: Mode, before_tree: &Tree, before_modes: &Modes, out: &mut Vec<String>) {
    if has_tmp_leftover(&fx.home) {
        out.push(format!("[{label}] 임시 항목이 남았다"));
    }
    if matches!(mode, Mode::Rollback | Mode::Fail) {
        if &fx.home_tree() != before_tree {
            out.push(format!("[{label}] 되돌림 뒤 홈 트리가 시작과 다르다"));
        }
        let m = modes(&fx.home);
        if &m != before_modes {
            let diff: Vec<String> = before_modes
                .iter()
                .filter(|(k, v)| m.get(*k) != Some(*v))
                .map(|(k, v)| format!("{k:?} {v:o}→{:?}", m.get(k).map(|x| format!("{x:o}"))))
                .collect();
            out.push(format!("[{label}] 되돌림 뒤 모드가 시작과 다르다: {diff:?}"));
        }
    }
}

// ---------------------------------------------------------------- 1. 대상(옛 설치) 최상위가 제한 권한일 때 갱신

#[test]
fn update_succeeds_when_installed_root_is_restrictive() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550, 0o700] {
        for mode in MODES {
            let label = format!("{rm:o}/{mode:?}");
            let fx = Fx::new(&format!("mode3-upd-{rm:o}-{mode:?}"));
            let _c = Cleanup(fx.root.clone());
            let dest = fx.skills().join("codemap");
            chmod(&dest, rm);
            let plan = match fx.plan() {
                Ok(p) => p,
                Err(e) => {
                    all.push(format!("[{label}] 계획 실패 {e}"));
                    continue;
                }
            };
            if !plan.actions.iter().any(|a| a == "update-skill codemap") {
                all.push(format!("[{label}] update-skill codemap 이 계획에 없다: {:?}", plan.actions));
                continue;
            }
            let (bt, bm) = (fx.home_tree(), modes(&fx.home));
            for l in run_mode(&plan, mode, "after-update", "codemap") {
                all.push(format!("[{label}] {l}"));
            }
            if mode == Mode::Commit {
                match std::fs::read_to_string(dest.join("SKILL.md")) {
                    Ok(s) if !s.contains("옛 codemap") => {}
                    other => all.push(format!("[{label}] 확정 뒤 내용이 새 것이 아니다 {:?}", other.map(|s| s.len()))),
                }
            } else if mode_of(&dest) != Some(rm) {
                all.push(format!("[{label}] 되돌림 뒤 대상 루트 모드 {:?} (원래 {rm:o})", mode_of(&dest).map(|m| format!("{m:o}"))));
            }
            check(&fx, &label, mode, &bt, &bm, &mut all);
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 2. 보관 대상 최상위가 제한 권한일 때 보관

#[test]
fn archive_succeeds_when_skill_root_is_restrictive() {
    let mut all = Vec::new();
    for rm in [0o500u32, 0o550, 0o700] {
        for mode in MODES {
            let label = format!("{rm:o}/{mode:?}");
            let fx = Fx::new(&format!("mode3-arc-{rm:o}-{mode:?}"));
            let _c = Cleanup(fx.root.clone());
            let src = fx.skills().join("heretic");
            chmod(&src, rm);
            let plan = match fx.plan() {
                Ok(p) => p,
                Err(e) => {
                    all.push(format!("[{label}] 계획 실패 {e}"));
                    continue;
                }
            };
            if !plan.actions.iter().any(|a| a == "archive-skill heretic") {
                all.push(format!("[{label}] archive-skill heretic 이 계획에 없다: {:?}", plan.actions));
                continue;
            }
            let (bt, bm) = (fx.home_tree(), modes(&fx.home));
            for l in run_mode(&plan, mode, "after-archive", "heretic") {
                all.push(format!("[{label}] {l}"));
            }
            let arc = fx.archive().join("heretic");
            if mode == Mode::Commit {
                if src.exists() {
                    all.push(format!("[{label}] 보관 뒤 제자리에 skills/heretic 이 남았다"));
                }
                if mode_of(&arc) != Some(rm) {
                    all.push(format!("[{label}] 보관본 루트 모드 {:?} (원래 {rm:o})", mode_of(&arc).map(|m| format!("{m:o}"))));
                }
            } else if mode_of(&src) != Some(rm) {
                all.push(format!("[{label}] 되돌림 뒤 skills/heretic 루트 모드 {:?} (원래 {rm:o})", mode_of(&src).map(|m| format!("{m:o}"))));
            }
            check(&fx, &label, mode, &bt, &bm, &mut all);
        }
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}

// ---------------------------------------------------------------- 3. 하위 폴더가 제한 권한일 때

#[test]
fn restrictive_subdirs_survive_update_archive_and_rollback() {
    let mut all = Vec::new();
    for mode in MODES {
        let label = format!("{mode:?}");
        let fx = Fx::new(&format!("mode3-sub-{mode:?}"));
        let _c = Cleanup(fx.root.clone());
        // 갱신 대상 codemap/scripts(옛 읽기 전용 파일 포함) 와 보관 대상 heretic/data 를 0500 으로.
        let dest = fx.skills().join("codemap");
        let src = fx.skills().join("heretic");
        chmod(&dest.join("scripts"), 0o500);
        chmod(&src.join("data"), 0o500);
        let plan = match fx.plan() {
            Ok(p) => p,
            Err(e) => {
                all.push(format!("[{label}] 계획 실패 {e}"));
                continue;
            }
        };
        for need in ["update-skill codemap", "archive-skill heretic"] {
            if !plan.actions.iter().any(|a| a == need) {
                all.push(format!("[{label}] {need} 이 계획에 없다: {:?}", plan.actions));
            }
        }
        let (bt, bm) = (fx.home_tree(), modes(&fx.home));
        for l in run_mode(&plan, mode, "after-archive", "heretic") {
            all.push(format!("[{label}] {l}"));
        }
        match mode {
            Mode::Commit => {
                // 보관본의 하위 폴더 모드가 보존된다.
                let m = mode_of(&fx.archive().join("heretic/data"));
                if m != Some(0o500) {
                    all.push(format!("[{label}] 보관본 data 모드 {:?} (원래 500)", m.map(|m| format!("{m:o}"))));
                }
                match std::fs::read_to_string(dest.join("SKILL.md")) {
                    Ok(s) if !s.contains("옛 codemap") => {}
                    other => all.push(format!("[{label}] 갱신 내용이 새 것이 아니다 {:?}", other.map(|s| s.len()))),
                }
            }
            Mode::Rollback | Mode::Fail => {
                for (p, want) in [(dest.join("scripts"), 0o500u32), (src.join("data"), 0o500)] {
                    if mode_of(&p) != Some(want) {
                        all.push(format!("[{label}] 되돌림 뒤 {} 모드 {:?} (원래 {want:o})", p.display(), mode_of(&p).map(|m| format!("{m:o}"))));
                    }
                }
            }
        }
        check(&fx, &label, mode, &bt, &bm, &mut all);
    }
    assert!(all.is_empty(), "{}건:\n{}", all.len(), all.join("\n"));
}
