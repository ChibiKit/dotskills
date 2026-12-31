// ds11a2m 계약 시험: 스킬 설치·갱신·보관과 되돌림에서 유닉스 권한 비트(rwx 9비트)를 보존한다.
// 현재 구현은 `fs::write` 로 새 파일을 만들고 비교 트리가 바이트만 읽으므로 0755 가 0644 로 바뀐다. 이 파일은 그 반례를 고정한다.
// 기존 apply_skills_fs.rs · apply_skills_run.rs · apply_skills_hold1~3.rs · skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다.
// 유닉스 시험은 `unix_cases` 모듈(cfg(unix)), 윈도 시험은 `windows_cases` 모듈(cfg(windows))이다. 윈도 쪽은 현행 동작(읽기 전용 속성 처리 등)만 확인한다.
// 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수는 읽지도 바꾸지도 않는다. umask 시험은 시험 실행 파일을 `sh -c 'umask …'` 로 다시 띄운 서브프로세스에서 돈다.

#[allow(unused_imports)]
use crate::common;
use dotskills::host::claude_apply::skills::*;
#[allow(unused_imports)]
use crate::skills_common::*;

#[allow(dead_code)]
fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

#[cfg(unix)]
mod unix_cases {
    use super::*;
    use std::collections::BTreeMap;
    use std::io;
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
    use std::path::Path;
    use std::process::Command;

    /// 상대 경로(루트는 빈 문자열) → 권한 비트 `mode & 0o7777`. 링크는 키 끝 `@`, 값 0(따라가지 않는다).
    type Modes = BTreeMap<String, u32>;

    // 명세 표: 소스 스킬 트리가 가져야 할 권한. 설치·갱신 뒤 대상 트리가 정확히 이 표(과 이름 목록)와 같아야 한다.
    // 소스에 더 들어 있는 제외 항목(tests · reviews · node_modules · .git) · 빈 폴더 `scripts/empty-dir` · 링크는 대상에 없다(현행 유지).
    const CM_MODES: &[(&str, u32)] = &[
        ("", 0o750),
        (".claude-plugin", 0o700),
        (".claude-plugin/plugin.json", 0o600),
        ("SKILL.md", 0o644),
        ("docs", 0o750),
        ("docs/NOTICE", 0o444),
        ("scripts", 0o755),
        ("scripts/deep", 0o700),
        ("scripts/deep/run.sh", 0o700),
        ("scripts/map.mjs", 0o755),
    ];
    const DT_MODES: &[(&str, u32)] = &[
        ("", 0o755),
        (".claude-plugin", 0o755),
        (".claude-plugin/plugin.json", 0o644),
        ("SKILL.md", 0o644),
        ("lib", 0o700),
        ("lib/a.mjs", 0o500),
    ];

    fn chmod(p: &Path, mode: u32) {
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode))
            .unwrap_or_else(|e| panic!("chmod {mode:o} {}: {e}", p.display()));
    }

    fn table(rows: &[(&str, u32)]) -> Modes {
        rows.iter().map(|(k, m)| ((*k).to_owned(), *m)).collect()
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
        out.insert(String::new(), std::fs::symlink_metadata(root).unwrap().mode() & 0o7777);
        walk(root, root, &mut out);
        out
    }

    /// `prefix`(예: `heretic`) 자신과 그 아래만 뽑아 키에서 접두어를 뗀 사본.
    fn sub(m: &Modes, prefix: &str) -> Modes {
        m.iter()
            .filter_map(|(k, v)| {
                if k == prefix {
                    Some((String::new(), *v))
                } else {
                    k.strip_prefix(&format!("{prefix}/")).map(|r| (r.to_owned(), *v))
                }
            })
            .collect()
    }

    /// 깊은 것부터 바꾼다(부모 권한이 자식 chmod 를 막지 않게).
    fn apply_modes(base: &Path, rows: &[(&str, u32)]) {
        let mut v = rows.to_vec();
        v.sort_by_key(|(r, _)| std::cmp::Reverse(if r.is_empty() { 0 } else { r.matches('/').count() + 1 }));
        for (rel, m) in v {
            chmod(&if rel.is_empty() { base.to_owned() } else { base.join(rel) }, m);
        }
    }

    /// 저장소의 codemap 소스에 파일 몇 개·빈 폴더·링크를 더하고 `CM_MODES` 권한을 입힌다.
    fn prep_codemap(fx: &Fx) {
        let d = fx.repo.join("skills/codemap");
        write_text(&d.join("scripts/deep/run.sh"), "#!/bin/sh\necho deep\n");
        write_text(&d.join("docs/NOTICE"), "공지\n");
        std::fs::create_dir_all(d.join("scripts/empty-dir")).unwrap();
        symlink("map.mjs", d.join("scripts/link.mjs")).unwrap();
        symlink("../docs", d.join("scripts/linkdir")).unwrap();
        apply_modes(&d, CM_MODES);
    }

    fn prep_dual_track(fx: &Fx) {
        apply_modes(&fx.repo.join("plugins/dual-track"), DT_MODES);
    }

    fn run_ok(plan: &SkillPlan) -> SkillRun {
        run_plan(plan, None).unwrap_or_else(|e| panic!("run_plan 실패: {e}"))
    }

    /// 설치(신규): 빈 홈에 둘 다 설치한다. 대상 권한이 표와 같고 소스는 그대로이며 다시 계획하면 할 일이 없다.
    fn check_install(tag: &str) {
        let fx = Fx::bare(tag);
        prep_codemap(&fx);
        prep_dual_track(&fx);
        let (src_cm, src_dt) = (modes(&fx.repo.join("skills/codemap")), modes(&fx.repo.join("plugins/dual-track")));
        assert_eq!(src_cm.get("").copied(), Some(0o750), "시험 준비");
        let plan = fx.plan_ok();
        assert_eq!(plan.actions, strs(&["install-skill codemap", "install-skill dual-track"]), "{tag}");
        commit(run_ok(&plan));
        assert_eq!(modes(&fx.skills().join("codemap")), table(CM_MODES), "{tag}: codemap 설치 권한");
        assert_eq!(modes(&fx.skills().join("dual-track")), table(DT_MODES), "{tag}: dual-track 설치 권한");
        assert_eq!(modes(&fx.repo.join("skills/codemap")), src_cm, "{tag}: 소스 권한이 바뀌었다");
        assert_eq!(modes(&fx.repo.join("plugins/dual-track")), src_dt, "{tag}: 소스 권한이 바뀌었다");
        assert!(fx.plan_ok().actions.is_empty(), "{tag}: 설치 직후에는 할 일이 없어야 한다(멱등)");
        assert_no_tmp_leftovers(&fx.home);
    }

    /// 갱신(덮어쓰기) + 보관 + 되돌림: 낡은 codemap 이 표 권한으로 바뀌고, 보관된 폴더는 권한이 그대로이며, `rollback` 이 모든 권한을 원래대로 돌린다.
    fn check_update_archive_rollback(tag: &str) {
        let fx = Fx::new(tag);
        prep_codemap(&fx);
        let dest = fx.skills().join("codemap");
        // 대상은 소스와 다른 비표준 권한으로 시작한다(덮어쓴 뒤에는 모두 소스 표를 따라야 한다).
        chmod(&dest.join("SKILL.md"), 0o600);
        chmod(&dest.join("scripts"), 0o700);
        chmod(&dest, 0o711);
        let heretic = fx.skills().join("heretic");
        chmod(&heretic.join("data/x.txt"), 0o700);
        chmod(&heretic.join("data"), 0o750);
        chmod(&heretic, 0o711);
        let (before_modes, before_tree) = (modes(&fx.skills()), fx.home_tree());
        let plan = fx.plan_ok();
        assert_eq!(
            plan.actions,
            strs(&["update-skill codemap", "archive-skill heretic", "archive-skill synced", "archive-skill youtube-research"]),
            "{tag}"
        );
        let run = run_ok(&plan);
        assert_eq!(modes(&dest), table(CM_MODES), "{tag}: 갱신 뒤 codemap 권한");
        assert_eq!(
            sub(&modes(&fx.archive()), "heretic"),
            sub(&before_modes, "heretic"),
            "{tag}: 보관된 폴더의 권한이 바뀌었다"
        );
        assert!(!fx.skills().join("heretic").exists());
        rollback(run).unwrap_or_else(|e| panic!("rollback 실패: {e}"));
        assert_eq!(modes(&fx.skills()), before_modes, "{tag}: 되돌린 뒤 권한이 원래와 다르다");
        assert_eq!(fx.home_tree(), before_tree, "{tag}: 되돌린 뒤 내용이 원래와 다르다");
        assert_no_tmp_leftovers(&fx.home);
    }

    /// 설치: 파일(0755 · 0700 · 0644 · 0600 · 0444) · 폴더(0750 · 0700 · 0755 · 0711 · 0500 파일 아래 0700 폴더) 권한이 표대로 재현된다.
    #[test]
    fn install_reproduces_file_and_dir_modes() {
        check_install("mode1-install");
    }

    /// 갱신 + 보관 + 되돌림. 대상의 옛 권한(0711 · 0600 · 0700)이 아니라 소스 권한이 남고, 되돌림은 옛 권한을 되살린다.
    #[test]
    fn update_overwrites_modes_and_rollback_restores_original_modes() {
        check_update_archive_rollback("mode1-update");
    }

    /// 갱신 중 실패(after-update 주입)로 자동 되돌려도 옛 권한과 내용이 그대로다.
    #[test]
    fn failed_update_run_restores_original_modes() {
        let fx = Fx::new("mode1-failpoint");
        prep_codemap(&fx);
        let dest = fx.skills().join("codemap");
        chmod(&dest.join("SKILL.md"), 0o600);
        chmod(&dest.join("scripts"), 0o700);
        chmod(&dest, 0o711);
        let (before_modes, before_tree) = (modes(&fx.skills()), fx.home_tree());
        let plan = fx.plan_ok();
        let fp = |phase: &str, _p: &Path| -> io::Result<()> {
            if phase == "after-update" {
                Err(io::Error::other("주입된 실패"))
            } else {
                Ok(())
            }
        };
        let err = run_plan(&plan, Some(&fp)).unwrap_err();
        assert_eq!(err.code, "apply-failed", "{err}");
        assert_eq!(modes(&fx.skills()), before_modes, "자동 되돌림 뒤 권한");
        assert_eq!(fx.home_tree(), before_tree, "자동 되돌림 뒤 내용");
        assert_no_tmp_leftovers(&fx.home);
    }

    /// setuid · setgid · sticky 는 보존하지 않는다(원본 JS `copyFileSync` 도 보존하지 않는다). 대상 비트는 하위 9비트뿐이다.
    /// 비교도 하위 9비트만 본다: 설치 직후 할 일이 없고, 대상에만 특수 비트가 붙어도 갱신하지 않는다.
    #[test]
    fn special_bits_are_not_preserved_and_not_compared() {
        let fx = Fx::bare("mode1-special");
        prep_codemap(&fx);
        prep_dual_track(&fx);
        let src = fx.repo.join("skills/codemap");
        chmod(&src.join("scripts/map.mjs"), 0o6755);
        chmod(&src.join("scripts/deep/run.sh"), 0o4700);
        chmod(&src.join("docs"), 0o1750);
        let m = modes(&src);
        assert_eq!(m["scripts/map.mjs"], 0o6755, "시험 준비: 특수 비트가 소스에 붙지 않았다");
        assert_eq!(m["scripts/deep/run.sh"], 0o4700, "시험 준비");
        assert_eq!(m["docs"], 0o1750, "시험 준비");
        commit(run_ok(&fx.plan_ok()));
        let dest = fx.skills().join("codemap");
        assert_eq!(modes(&dest), table(CM_MODES), "특수 비트가 대상에 복사됐다");
        assert!(fx.plan_ok().actions.is_empty(), "특수 비트 차이로 갱신하려 한다");
        chmod(&dest.join("scripts/map.mjs"), 0o4755);
        assert!(fx.plan_ok().actions.is_empty(), "대상에만 붙은 특수 비트는 차이가 아니다");
        assert_eq!(modes(&dest)["scripts/map.mjs"], 0o4755, "계획이 대상을 건드렸다");
    }

    /// 비교 정책: 내용이 같고 권한(하위 9비트)만 다르면 "다름" 이다. 버전이 같아도 `update-skill` 로 계획하고, 실행하면 소스 권한으로 맞춘다.
    /// 파일 · 중첩 폴더 · 스킬 최상위 폴더 어느 쪽이 달라도 같다.
    #[test]
    fn mode_only_difference_is_an_update_that_fixes_modes() {
        let cases: &[(&str, u32)] = &[
            ("scripts/map.mjs", 0o644),
            (".claude-plugin/plugin.json", 0o644),
            ("scripts/deep/run.sh", 0o755),
            ("docs/NOTICE", 0o644),
            ("scripts", 0o700),
            ("scripts/deep", 0o755),
            ("", 0o755),
        ];
        for (i, (rel, mode)) in cases.iter().enumerate() {
            let tag = format!("mode1-only-{i}");
            let fx = Fx::bare(&tag);
            prep_codemap(&fx);
            prep_dual_track(&fx);
            commit(run_ok(&fx.plan_ok()));
            let dest = fx.skills().join("codemap");
            let dt_before = modes(&fx.skills().join("dual-track"));
            let tree_before = fx.home_tree();
            chmod(&if rel.is_empty() { dest.clone() } else { dest.join(rel) }, *mode);
            assert_eq!(fx.home_tree(), tree_before, "{rel}: 시험 준비는 내용을 바꾸지 않는다");
            let plan = fx.plan_ok();
            assert_eq!(plan.actions, strs(&["update-skill codemap"]), "{rel} {mode:o}: 모드만 다른 파일을 같다고 봤다");
            commit(run_ok(&plan));
            assert_eq!(modes(&dest), table(CM_MODES), "{rel}: 갱신해도 권한이 안 맞는다");
            assert_eq!(modes(&fx.skills().join("dual-track")), dt_before, "{rel}: 다른 스킬 권한이 바뀌었다");
            assert_eq!(fx.home_tree(), tree_before, "{rel}: 내용이 바뀌었다");
            assert!(fx.plan_ok().actions.is_empty(), "{rel}: 갱신 뒤에도 할 일이 남았다");
            assert_no_tmp_leftovers(&fx.home);
        }
    }

    /// 대조군: 내용이 다르고 버전이 같으면 권한 차이가 함께 있어도 기존대로 `local-modification` 이다.
    /// `diff` 줄은 내용 차이(`~`)만 낸다(권한만 다른 파일은 줄을 만들지 않는다). 막힌 홈은 그대로다.
    #[test]
    fn content_change_with_same_version_still_blocks_and_mode_only_files_add_no_diff() {
        let fx = Fx::bare("mode1-block");
        prep_codemap(&fx);
        prep_dual_track(&fx);
        commit(run_ok(&fx.plan_ok()));
        let dest = fx.skills().join("codemap");
        chmod(&dest.join("SKILL.md"), 0o644);
        std::fs::write(dest.join("SKILL.md"), "손으로 고친 본문\n").unwrap();
        chmod(&dest.join("scripts/map.mjs"), 0o644);
        let (before_tree, before_modes) = (fx.home_tree(), modes(&fx.skills()));
        let e = fx.plan().expect_err("버전이 같고 내용이 다르면 막아야 한다");
        assert_eq!(e.code, "local-modification", "{e}");
        assert_eq!(e.message, "codemap");
        assert_eq!(e.diff, strs(&["diff codemap ~ SKILL.md"]));
        assert_eq!(fx.home_tree(), before_tree);
        assert_eq!(modes(&fx.skills()), before_modes);
    }

    /// 제외 이름(`.DS_Store` · `tests` 등)은 권한 비교에서도 빠진다: 소스와 대상의 제외 항목 권한이 달라도 할 일이 없다.
    #[test]
    fn excluded_entries_do_not_take_part_in_mode_comparison() {
        let fx = Fx::bare("mode1-excluded");
        prep_codemap(&fx);
        prep_dual_track(&fx);
        let src = fx.repo.join("skills/codemap");
        write_text(&src.join(".DS_Store"), "소스\n");
        chmod(&src.join(".DS_Store"), 0o644);
        commit(run_ok(&fx.plan_ok()));
        let dest = fx.skills().join("codemap");
        assert!(!dest.join(".DS_Store").exists() && !dest.join("tests").exists(), "제외 항목이 설치됐다");
        write_text(&dest.join(".DS_Store"), "대상\n");
        chmod(&dest.join(".DS_Store"), 0o600);
        write_text(&dest.join("tests/t.mjs"), "대상 시험\n");
        chmod(&dest.join("tests"), 0o700);
        assert!(fx.plan_ok().actions.is_empty(), "제외 항목의 권한이 비교에 들어갔다");
    }

    /// 링크는 현행 동작 유지: 소스 안의 링크는 설치되지 않고, 대상 안의 링크는 갱신 때 사라지며 `rollback` 이 되살린다.
    /// 링크는 어느 단계에서도 따라가지 않으므로 링크가 가리키는 바깥 파일의 권한은 바뀌지 않는다.
    #[test]
    fn symlinks_are_not_followed_by_mode_handling() {
        let fx = Fx::new("mode1-links");
        prep_codemap(&fx);
        let dest = fx.skills().join("codemap");
        let outside = fx.root.join("outside.txt");
        write_text(&outside, "바깥\n");
        chmod(&outside, 0o600);
        symlink(&outside, dest.join("scripts/out.txt")).unwrap();
        symlink("../.claude-plugin", dest.join("scripts/dl")).unwrap();
        let (before_modes, before_tree) = (modes(&fx.skills()), fx.home_tree());
        assert!(before_modes.contains_key("codemap/scripts/out.txt@") && before_modes.contains_key("codemap/scripts/dl@"));
        let run = run_ok(&fx.plan_ok());
        let after = modes(&dest);
        assert_eq!(after, table(CM_MODES), "갱신 뒤 대상 트리(링크 없음)");
        assert!(!after.keys().any(|k| k.ends_with('@')), "링크가 설치됐다: {after:?}");
        assert_eq!(file_mode(&outside), 0o600, "링크를 따라가 바깥 파일 권한을 바꿨다");
        rollback(run).unwrap_or_else(|e| panic!("rollback 실패: {e}"));
        assert_eq!(modes(&fx.skills()), before_modes);
        assert_eq!(fx.home_tree(), before_tree);
        assert_eq!(std::fs::read_link(dest.join("scripts/out.txt")).unwrap(), outside);
        assert_eq!(file_mode(&outside), 0o600);
    }

    fn file_mode(p: &Path) -> u32 {
        std::fs::symlink_metadata(p).unwrap().mode() & 0o7777
    }

    /// 시험 실행 파일을 `umask` 가 다른 서브프로세스로 다시 띄워 `umask_child_run` 을 돌린다.
    /// umask 가 0077 · 0000 · 0027 이어도 설치·갱신·되돌림 결과 권한이 표와 같아야 한다(프로세스 umask 를 바꾸지 않으므로 다른 시험에 영향이 없다).
    #[test]
    fn umask_does_not_change_reproduced_modes() {
        let exe = std::env::current_exe().expect("current_exe");
        for u in ["0077", "0000", "0027"] {
            let o = Command::new("sh")
                .args(["-c", "umask \"$1\" && shift && exec \"$@\"", "sh", u])
                .arg(&exe)
                .args(["--exact", &common::test_path(module_path!(), "umask_child_run"), "--nocapture", "--test-threads=1"])
                .output()
                .expect("sh");
            let (out, err) = (String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
            assert!(o.status.success(), "umask {u}: 자식 시험 실패\n{out}\n{err}");
            assert!(out.contains(&format!("UMASK_CHILD umask={u} ok")), "umask {u}: 자식이 실제로 돌지 않았다\n{out}\n{err}");
            assert!(out.contains("1 passed"), "umask {u}: 자식 시험 이름이 맞지 않는다\n{out}");
        }
    }

    /// `umask_does_not_change_reproduced_modes` 가 서브프로세스로 부르는 시험이다. 현재 프로세스 umask 를 만든 폴더 권한으로 알아낸 뒤
    /// 그 상태에서 설치 · 갱신 · 보관 · 되돌림을 돌린다(보통 실행에서는 평범한 umask 로 같은 흐름을 한 번 더 돌 뿐이다).
    #[test]
    fn umask_child_run() {
        let probe = common::sandbox("mode1-probe").join("probe");
        std::fs::create_dir(&probe).unwrap();
        let mask = 0o777 & !(std::fs::metadata(&probe).unwrap().mode() & 0o777);
        check_install("mode1-umask-i");
        check_update_archive_rollback("mode1-umask-u");
        println!("UMASK_CHILD umask={mask:04o} ok");
    }
}

#[cfg(windows)]
mod windows_cases {
    use super::*;

    /// 윈도: 권한 비트가 없다. 소스의 읽기 전용 속성은 대상으로 복사되지 않고(현행), 비교에도 들어가지 않는다.
    #[test]
    fn install_ignores_readonly_attribute_as_before() {
        let fx = Fx::bare("mode1-win-install");
        let ro = fx.repo.join("skills/codemap/scripts/map.mjs");
        set_readonly(&ro, true);
        let plan = fx.plan_ok();
        assert_eq!(plan.actions, strs(&["install-skill codemap", "install-skill dual-track"]));
        commit(run_plan(&plan, None).unwrap());
        let dest = fx.skills().join("codemap/scripts/map.mjs");
        assert_eq!(std::fs::read(&dest).unwrap(), std::fs::read(&ro).unwrap(), "바이트");
        assert!(readonly_set(&fx.skills()).is_empty(), "대상에 읽기 전용 속성이 생겼다: {:?}", readonly_set(&fx.skills()));
        assert!(fx.plan_ok().actions.is_empty(), "읽기 전용 속성 차이로 갱신하려 한다");
        set_readonly(&ro, false);
    }

    /// 윈도: 읽기 전용 옛 파일이 든 낡은 스킬을 갱신하고, `rollback` 이 읽기 전용 속성까지 되살린다(현행).
    #[test]
    fn update_and_rollback_handle_readonly_files_as_before() {
        let fx = Fx::new("mode1-win-update");
        let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
        assert!(!ro.is_empty(), "시험 준비: 읽기 전용 옛 파일이 있어야 한다");
        let run = run_plan(&fx.plan_ok(), None).unwrap();
        assert!(!fx.skills().join("codemap/scripts/old.mjs").exists());
        rollback(run).unwrap();
        assert_eq!(fx.home_tree(), before);
        assert_eq!(readonly_set(&fx.home), ro, "읽기 전용 속성이 되살아나지 않았다");
        assert_no_tmp_leftovers(&fx.home);
    }

    /// 윈도: 내용이 같고 읽기 전용 속성만 다르면 같은 스킬이다(권한 비교는 유닉스 전용).
    #[test]
    fn readonly_only_difference_is_not_a_difference() {
        let fx = Fx::new("mode1-win-same");
        set_readonly(&fx.skills().join("dual-track/lib/a.mjs"), true);
        let plan = fx.plan_ok();
        assert!(!plan.actions.iter().any(|a| a.contains("dual-track")), "{:?}", plan.actions);
        set_readonly(&fx.skills().join("dual-track/lib/a.mjs"), false);
    }
}
