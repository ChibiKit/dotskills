// ds11a3 계약 보충 1(GPT 77-D 반려): 호스트 판독기(serde_json)가 거절하는 설정은 apply 가 쓰기 전에 `host-unreadable`(2)로 끝낸다.
// 설정 편집기는 이 값들을 수용하지만 판독기는 거절한다: 외톨이 서로게이트 이스케이프 · 범위를 넘는 수 · 재귀 한도(128)를 넘는 중첩.
// 실제 HOME·저장소를 건드리지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
mod apply_common;
mod common;

use apply_common::*;
use common::*;

/// 판독기가 거절하는 알 수 없는 키의 값(JSON 원문).
fn rejected_values() -> Vec<(&'static str, String)> {
    vec![
        ("lone-surrogate", r#""\ud800""#.to_owned()),
        ("number-out-of-range", "1e400".to_owned()),
        ("depth-140", format!("{}{}", "[".repeat(140), "]".repeat(140))),
    ]
}

/// 판독기가 받아들이는 비슷한 값.
fn accepted_values() -> Vec<(&'static str, String)> {
    vec![
        ("plain-string", r#""plain""#.to_owned()),
        ("exponent-1e2", "1e2".to_owned()),
        ("depth-10", format!("{}{}", "[".repeat(10), "]".repeat(10))),
    ]
}

/// `plugin_on` = 정본 플러그인 superpowers 가 `enabledPlugins` 에서 켜져 있음.
/// 아니면 그 키가 없고 `skills/superpowers` 폴더만 있어서 정본이 스킬로 충족된다.
/// 두 경우 모두 `theme` 뒤에 모르는 키 `zUnknown` 의 값으로 `raw` 를 넣는다.
fn make(tag: &str, plugin_on: bool, raw: &str) -> Ax {
    let ax = Ax::new(tag);
    let mut s = settings_base(&ax.home);
    let off = "\"superpowers@claude-plugins-official\": false";
    if plugin_on {
        s = s.replace(off, "\"superpowers@claude-plugins-official\": true");
    } else {
        s = s.replace(&format!("    {off},\n"), "");
        assert!(!s.contains("superpowers"), "fixture: plugin key must be gone");
        skill_at(&ax.skills().join("superpowers"), "superpowers", "스킬로 설치된 정본", None);
    }
    let tail = "\"theme\": \"dark\"";
    assert!(s.contains(tail), "fixture: theme member");
    let s = s.replace(tail, &format!("{tail},\n  \"zUnknown\": {raw}"));
    write_text(&ax.settings(), &s);
    ax
}

fn check_args(ax: &Ax) -> Vec<String> {
    vec![
        "check".to_owned(),
        "--repo".to_owned(),
        ax.repo.to_str().unwrap().to_owned(),
        "--home".to_owned(),
        ax.home.to_str().unwrap().to_owned(),
    ]
}

fn run_check(ax: &Ax) -> std::process::Output {
    let a = check_args(ax);
    let refs: Vec<&str> = a.iter().map(String::as_str).collect();
    ax.raw(&refs)
}

#[test]
fn unreadable_settings_apply_refuses_before_writing() {
    for (vname, raw) in rejected_values() {
        for plugin_on in [true, false] {
            for dry in [false, true] {
                let label = format!("{vname}/plugin_on={plugin_on}/dry={dry}");
                let ax = make(&format!("hu1-{vname}-{plugin_on}-{dry}"), plugin_on, &raw);
                let settings_before = ax.settings_bytes();
                let home_before = ax.home_tree();
                let repo_before = tree(&ax.repo, false);
                let o = if dry { ax.apply(&["--dry-run"]) } else { ax.apply(&[]) };
                assert_eq!(code(&o), 2, "{label}: stdout={} stderr={}", text(&o.stdout), err(&o));
                assert!(o.stdout.is_empty(), "{label}: stdout must be empty: {}", text(&o.stdout));
                let first = err(&o).lines().next().unwrap_or_default().to_owned();
                assert!(first.starts_with("error[host-unreadable]:"), "{label}: {first}");
                assert_eq!(ax.settings_bytes(), settings_before, "{label}: settings bytes changed");
                assert_eq!(ax.home_tree(), home_before, "{label}: home tree changed (skills, backups, temp files)");
                assert_eq!(tree(&ax.repo, false), repo_before, "{label}: repo tree changed");
                assert!(!ax.dotskills().exists(), "{label}: .dotskills must not be created");
            }
        }
    }
}

#[test]
fn unreadable_settings_check_reports_same_code() {
    for (vname, raw) in rejected_values() {
        for plugin_on in [true, false] {
            let label = format!("{vname}/plugin_on={plugin_on}");
            let ax = make(&format!("hu2-{vname}-{plugin_on}"), plugin_on, &raw);
            let c = run_check(&ax);
            assert_eq!(code(&c), 2, "{label}: check stdout={} stderr={}", text(&c.stdout), err(&c));
            assert!(has_error_code(&c, "host-unreadable"), "{label}: check: {}", err(&c));
            let a = ax.apply(&[]);
            assert_eq!(code(&a), code(&c), "{label}: apply and check exit codes differ");
            assert!(has_error_code(&a, "host-unreadable"), "{label}: apply: {}", err(&a));
        }
    }
}

#[test]
fn readable_look_alike_values_still_apply() {
    for (vname, raw) in accepted_values() {
        let ax = make(&format!("hu3-{vname}"), true, &raw);
        let c = run_check(&ax);
        assert_ne!(code(&c), 2, "{vname}: check must read the file: {}", err(&c));
        let o = ax.apply(&[]);
        assert_eq!(code(&o), 0, "{vname}: stdout={} stderr={}", text(&o.stdout), err(&o));
        assert_eq!(lines(&o).last().map(String::as_str), Some("ok"), "{vname}: {:?}", lines(&o));
        assert!(
            ax.settings_text().ends_with(&format!("\"theme\": \"dark\",\n  \"zUnknown\": {raw}\n}}")),
            "{vname}: unknown value must stay byte-identical: {}",
            ax.settings_text()
        );
        assert!(ax.drifts().is_empty(), "{vname}: {:?}", ax.drifts());
    }
}
