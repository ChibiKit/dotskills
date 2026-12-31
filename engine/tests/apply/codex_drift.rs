// ds12b2 계약 시험 (2/3): `apply_codex` 의 켜기·끄기 규칙·드리프트/버전(`remaining`)·토큰·호스트 격리·BOM/CRLF 보존.
// 규칙은 `.dualtrack/ds12b2/spec.md`. 모든 기대는 글자 리터럴이다. 실제 홈·저장소를 건드리지 않는다. 구현 과제는 이 파일을 고칠 수 없다.

use crate::apply_common;
use crate::apply_codex_common::*;
use crate::apply_common::{tree, write_text};
use dotskills::host::claude_apply::ApplyOpt;
use dotskills::host::codex_apply::codex_skill_list_tokens;
use dotskills::host::codex_apply::toml_edit::list_codex_plugins;
use serde_json::json;
use std::path::Path;

/// 끝 드리프트 판정 직전에 `~/.codex/skills` 에 정본 밖 폴더를 하나 더한다.
fn add_stray_skill(point: &str, home: &Path) {
    if point == "codex-before-drift" {
        let p = home.join(".codex/skills/zzz-stray/SKILL.md");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"x").unwrap();
    }
}

fn plugin_actions(actions: &[String]) -> Vec<String> {
    actions.iter().filter(|a| a.starts_with("enable-plugin ") || a.starts_with("disable-plugin ")).cloned().collect()
}

fn sorted_entries(bytes: &[u8]) -> Vec<(String, Option<bool>)> {
    let mut v: Vec<(String, Option<bool>)> = list_codex_plugins(Some(bytes)).unwrap().into_iter().map(|e| (e.key, e.enabled)).collect();
    v.sort();
    v
}

fn plugin_json(version: &str) -> String {
    format!("{{ \"name\": \"dual-track\", \"version\": \"{version}\" }}")
}

// ---------------------------------------------------------------- A 켜기·끄기 규칙

#[test]
fn plugin_on_off_follows_name_host_and_source_rules() {
    // (이름, config.toml, 플러그인 동작 줄, 적용 뒤 (키, enabled) 목록)
    let sp_on = "[plugins.\"superpowers@openai-curated\"]\nenabled = true\n";
    type DriftCase<'a> = (&'a str, String, Vec<&'a str>, Vec<(&'a str, Option<bool>)>);
    let cases: Vec<DriftCase<'_>> = vec![
        ("already-on", sp_on.to_owned(), vec![], vec![("superpowers@openai-curated", Some(true))]),
        (
            "turn-on-existing-table",
            "[plugins.\"superpowers@openai-curated\"]\nenabled = false\n".to_owned(),
            vec!["enable-plugin superpowers@openai-curated"],
            vec![("superpowers@openai-curated", Some(true))],
        ),
        (
            "turn-on-creates-the-table",
            "model = \"x\"\n".to_owned(),
            vec!["enable-plugin superpowers@openai-curated"],
            vec![("superpowers@openai-curated", Some(true))],
        ),
        (
            "off-when-name-is-outside-the-canon-case-insensitively",
            format!("{sp_on}\n[plugins.\"Rogue@Evil\"]\nenabled = true\n"),
            vec!["disable-plugin Rogue@Evil"],
            vec![("Rogue@Evil", Some(false)), ("superpowers@openai-curated", Some(true))],
        ),
        (
            "off-when-the-canon-host-is-not-plugin",
            format!("{sp_on}\n[plugins.\"codemap@m\"]\nenabled = true\n\n[plugins.\"teach@m\"]\nenabled = true\n"),
            vec!["disable-plugin codemap@m", "disable-plugin teach@m"],
            vec![("codemap@m", Some(false)), ("superpowers@openai-curated", Some(true)), ("teach@m", Some(false))],
        ),
        (
            "already-off-entries-are-left-alone-and-never-deleted",
            format!("{sp_on}\n[plugins.\"rogue@x\"]\nenabled = false\n\n[plugins.\"codemap@m\"]\nenabled = false\n"),
            vec![],
            vec![("codemap@m", Some(false)), ("rogue@x", Some(false)), ("superpowers@openai-curated", Some(true))],
        ),
        (
            "same-name-other-market-is-neither-turned-off-nor-a-substitute",
            "[plugins.\"superpowers@other\"]\nenabled = true\n".to_owned(),
            vec!["enable-plugin superpowers@openai-curated"],
            vec![("superpowers@openai-curated", Some(true)), ("superpowers@other", Some(true))],
        ),
    ];
    let mut fails: Vec<String> = Vec::new();
    for (i, (label, config, want_actions, want_entries)) in cases.iter().enumerate() {
        let cx = Cx::fresh(&format!("drift-onoff-{i}"));
        write_text(&cx.config(), config);
        let report = match cx.apply() {
            Ok(r) => r,
            Err(e) => {
                fails.push(format!("{label}: apply 실패 {e}"));
                continue;
            }
        };
        let got = plugin_actions(&report.actions);
        if got != strs(want_actions) {
            fails.push(format!("{label}: 동작 줄 {got:?} != {want_actions:?}"));
        }
        let entries = sorted_entries(&std::fs::read(cx.config()).unwrap());
        let want: Vec<(String, Option<bool>)> = want_entries.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect();
        if entries != want {
            fails.push(format!("{label}: 적용 뒤 항목 {entries:?} != {want:?}"));
        }
        // 저장소 소스 플러그인(dual-track)은 apply 가 켜지 않는다: config 에 없으면 missing 으로 남는다.
        if !entries.iter().any(|(k, _)| k == "dual-track@dotskills") && !report.remaining.contains(&"missing codex:dual-track".to_owned()) {
            fails.push(format!("{label}: dual-track 은 켜지 않고 missing 으로 남아야 한다: {:?}", report.remaining));
        }
        if entries.iter().any(|(k, _)| k.starts_with("dual-track@")) {
            fails.push(format!("{label}: dual-track 항목이 생겼다"));
        }
    }
    assert!(fails.is_empty(), "{}", fails.join("\n"));
}

// ---------------------------------------------------------------- F 드리프트·버전

#[test]
fn marketplace_version_equals_repo_flags_a_stale_or_unknown_plugin_cache() {
    // (이름, 저장소 plugin.json 버전, 캐시 버전 폴더들, 기대 remaining)
    let cases: Vec<(&str, &str, Vec<&str>, Vec<&str>)> = vec![
        ("older-cache", "1.3.3", vec!["1.2.0", "1.3.0"], vec!["version-mismatch codex:dual-track want=1.3.3 have=1.3.0"]),
        ("same-version", "1.3.3", vec!["1.3.3"], vec![]),
        ("latest-of-several-matches", "1.3.3", vec!["1.0.0", "1.3.3"], vec![]),
        ("numeric-not-text-order", "1.10.0", vec!["1.9.0", "1.10.0"], vec![]),
        ("numeric-latest-is-older", "1.10.0", vec!["1.9.0"], vec!["version-mismatch codex:dual-track want=1.10.0 have=1.9.0"]),
        ("newer-cache-also-differs", "1.3.3", vec!["1.4.0"], vec!["version-mismatch codex:dual-track want=1.3.3 have=1.4.0"]),
        ("no-cache-is-unknown", "1.3.3", vec![], vec!["version-mismatch codex:dual-track want=1.3.3 have=unknown"]),
    ];
    let mut fails: Vec<String> = Vec::new();
    for (i, (label, repo_version, cache, want)) in cases.iter().enumerate() {
        let cx = Cx::fresh(&format!("drift-ver-{i}"));
        write_text(&cx.repo.join("plugins/dual-track/.claude-plugin/plugin.json"), &plugin_json(repo_version));
        write_text(&cx.config(), "[plugins.\"dual-track@dotskills\"]\nenabled = true\n\n[plugins.\"superpowers@openai-curated\"]\nenabled = true\n");
        // 마켓플레이스 소스는 캐시 버전이 무엇이든 비교하지 않는다.
        write_text(&cx.cache().join("openai-curated/superpowers/0.0.1/marker.txt"), "캐시\n");
        for v in cache {
            write_text(&cx.cache().join("dotskills/dual-track").join(v).join("marker.txt"), "캐시\n");
        }
        match cx.apply() {
            Ok(r) => {
                if r.remaining != strs(want) {
                    fails.push(format!("{label}: remaining {:?} != {want:?}", r.remaining));
                }
                if !r.actions.iter().all(|a| !a.contains("dual-track")) {
                    fails.push(format!("{label}: apply 는 플러그인 캐시를 설치하지 않는다: {:?}", r.actions));
                }
            }
            Err(e) => fails.push(format!("{label}: apply 실패 {e}")),
        }
        if cx.cache().join("dotskills/dual-track").exists() == cache.is_empty() {
            fails.push(format!("{label}: 캐시 폴더를 만들거나 지웠다"));
        }
    }
    assert!(fails.is_empty(), "{}", fails.join("\n"));
}

#[test]
fn remaining_lists_missing_then_disabled_then_version_mismatch_in_canon_order() {
    let cx = Cx::seeded("drift-order");
    for name in ["plug-missing", "plug-disabled"] {
        write_text(&cx.repo.join(format!("plugins/{name}/.claude-plugin/plugin.json")), &format!("{{ \"name\": \"{name}\", \"version\": \"1.0.0\" }}"));
        cx.add_skill(name, &format!("plugins/{name}"), json!({ "codex": "plugin" }));
    }
    write_text(&cx.config(), "[plugins.\"dual-track@dotskills\"]\nenabled = true\n\n[plugins.\"plug-disabled@dotskills\"]\nenabled = false\n\n[plugins.\"superpowers@openai-curated\"]\nenabled = true\n");
    write_text(&cx.cache().join("dotskills/dual-track/1.3.0/marker.txt"), "캐시\n");
    std::fs::remove_dir_all(cx.cache().join("dotskills/dual-track/1.3.3")).unwrap(); // 시드가 둔 현재 버전 캐시를 치워 가장 새 것이 1.3.0 이 되게 한다
    let report = cx.apply().expect("apply");
    assert_eq!(
        report.remaining,
        strs(&[
            "missing codex:plug-missing",
            "disabled codex:plug-disabled",
            "version-mismatch codex:dual-track want=1.3.3 have=1.3.0",
        ])
    );
    assert!(plugin_actions(&report.actions).is_empty(), "{:?}", report.actions);
}

#[test]
fn drift_is_judged_after_the_writes_and_extra_state_is_reported_not_fatal() {
    let cx = Cx::seeded("drift-extra");
    let opt = ApplyOpt { dry_run: false, failpoint: Some(add_stray_skill) };
    let report = cx.apply_with(&opt).expect("남은 차이는 오류가 아니라 보고값이다");
    assert_eq!(report.actions, full_actions());
    assert_eq!(report.remaining, strs(&["extra codex:zzz-stray"]));
    assert_eq!(report.backup, None);
    assert!(cx.skills().join("zzz-stray/SKILL.md").exists(), "apply 가 만든 것이 아니므로 건드리지 않는다");
    assert_eq!(read_text(&cx.config()), CONFIG_AFTER);
}

// ---------------------------------------------------------------- G 토큰

#[test]
fn tokens_for_the_canonical_list_are_a_literal_under_the_budget() {
    let cx = Cx::seeded("drift-tokens");
    let report = cx.apply().expect("apply");
    // SKILL.md 바이트: codemap 72 + grill-me 58 = 130 → 올림(130/4) = 33
    assert_eq!(report.tokens, 33);
    assert!(report.tokens <= 4000);
    assert_eq!(codex_skill_list_tokens(&cx.home), 33);
}

#[test]
fn tokens_grow_with_an_oversized_source_and_it_is_a_value_not_an_error() {
    let cx = Cx::seeded("drift-tokens-big");
    cx.add_skill("bulk", "skills/bulk", json!({ "codex": "skills-dir" }));
    write_text(&cx.repo.join("skills/bulk/SKILL.md"), &"x".repeat(20000));
    let report = cx.apply().expect("예산 위반은 오류가 아니다");
    // 72 + 58 + 20000 = 20130 바이트 → 올림(20130/4) = 5033
    assert_eq!(report.tokens, 5033);
    assert!(report.tokens > 4000);
    assert!(report.remaining.is_empty(), "{:?}", report.remaining);
    assert!(report.actions.contains(&"install-skill bulk".to_owned()), "{:?}", report.actions);
}

#[test]
fn codex_skill_list_tokens_counts_visible_skill_folders_only() {
    let cx = Cx::fresh("drift-tokens-count");
    assert_eq!(codex_skill_list_tokens(&cx.home), 0, ".codex 가 없으면 0");
    write_text(&cx.skills().join("a/SKILL.md"), "0123456789");
    write_text(&cx.skills().join("b/SKILL.md"), "0123456");
    write_text(&cx.skills().join(".hid/SKILL.md"), &"h".repeat(100));
    write_text(&cx.skills().join("c/notes.md"), &"n".repeat(100));
    write_text(&cx.skills().join("d/sub/SKILL.md"), &"s".repeat(100));
    write_text(&cx.skills().join("loose.md"), &"l".repeat(100));
    write_text(&cx.home.join(".claude/skills/z/SKILL.md"), &"z".repeat(400));
    // (10 + 7) = 17 바이트 → 올림(17/4) = 5
    assert_eq!(codex_skill_list_tokens(&cx.home), 5);
}

// ---------------------------------------------------------------- H 호스트 격리

#[test]
fn apply_neither_reads_nor_writes_the_claude_tree() {
    for dry in [false, true] {
        let cx = Cx::seeded(&format!("drift-iso-{dry}"));
        // 읽으면 host-unreadable 이 될 깨진 Claude 설정과 미끼 스킬.
        write_text(&cx.home.join(".claude/settings.json"), "{ broken json");
        write_text(&cx.home.join(".claude/skills/codemap/SKILL.md"), "미끼\n");
        write_text(&cx.home.join(".claude/skills-archive/old/SKILL.md"), "미끼\n");
        let claude_before: Vec<_> = tree(&cx.home, false).into_iter().filter(|(k, _)| k.starts_with(".claude")).collect();
        let stamp = mtime(&cx.home.join(".claude/settings.json"));
        let result = if dry { cx.apply_with(&cx.dry()) } else { cx.apply() };
        let report = result.expect("깨진 Claude 설정은 Codex 적용과 무관하다");
        assert_eq!(report.actions, full_actions());
        let claude_after: Vec<_> = tree(&cx.home, false).into_iter().filter(|(k, _)| k.starts_with(".claude")).collect();
        assert_eq!(claude_after, claude_before, "dry={dry}: .claude 트리 불변");
        assert_eq!(mtime(&cx.home.join(".claude/settings.json")), stamp);
    }
}

fn scenario(cx: &Cx) -> (Vec<String>, Vec<String>, usize, Vec<u8>, apply_common::Tree) {
    let r = cx.apply().expect("apply");
    (r.actions, r.remaining, r.tokens, std::fs::read(cx.config()).unwrap(), tree(&cx.codex(), false))
}

#[test]
fn environment_variables_do_not_change_the_result() {
    if !crate::common::alone_in_process(&crate::common::test_path(module_path!(), "environment_variables_do_not_change_the_result")) {
        return;
    }
    let reference = Cx::seeded("drift-env-ref");
    let want = scenario(&reference);
    let cx = Cx::seeded("drift-env");
    let decoy = cx.root.join("env-decoy");
    std::fs::create_dir_all(&decoy).unwrap();
    let vars = ["TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "CODEX_HOME"];
    let saved: Vec<(&str, Option<std::ffi::OsString>)> = vars.iter().map(|v| (*v, std::env::var_os(v))).collect();
    for v in vars {
        std::env::set_var(v, &decoy);
    }
    let got = scenario(&cx);
    for (v, old) in saved {
        match old {
            Some(o) => std::env::set_var(v, o),
            None => std::env::remove_var(v),
        }
    }
    assert_eq!(got, want, "환경 변수를 바꿔도 결과가 같다");
    assert!(names(&decoy).is_empty(), "환경 변수가 가리키는 폴더에는 아무것도 생기지 않는다: {:?}", names(&decoy));
}

// ---------------------------------------------------------------- I BOM·CRLF

#[test]
fn bom_and_crlf_files_keep_every_byte_outside_the_edit() {
    let cx = Cx::fresh("drift-bom");
    let config_before = [BOM, "model = \"gpt-5\"\r\n\r\n[plugins.\"superpowers@openai-curated\"]\r\nenabled = false\r\n".as_bytes()].concat();
    let agents_before = [BOM, "# 지침\r\n".as_bytes()].concat();
    std::fs::create_dir_all(cx.codex()).unwrap();
    std::fs::write(cx.config(), &config_before).unwrap();
    std::fs::write(cx.agents(), &agents_before).unwrap();
    let report = cx.apply().expect("apply");
    assert!(report.actions.starts_with(&strs(&["enable-plugin superpowers@openai-curated", "update-agents-block"])), "{:?}", report.actions);
    let config_after = [BOM, "model = \"gpt-5\"\r\n\r\n[plugins.\"superpowers@openai-curated\"]\r\nenabled = true\r\n".as_bytes()].concat();
    let agents_after = [
        BOM,
        "# 지침\r\n\r\n<!-- dotskills:begin humanize-codex -->\r\n개발 과제에서는 humanize-korean 을 쓰지 않는다\r\n<!-- dotskills:end humanize-codex -->\r\n".as_bytes(),
    ]
    .concat();
    assert_eq!(std::fs::read(cx.config()).unwrap(), config_after);
    assert_eq!(std::fs::read(cx.agents()).unwrap(), agents_after);
}
