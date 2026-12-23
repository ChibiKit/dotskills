// ds11a2 계약 시험 1/2: 스킬 비교 트리·버전·계획(`dotskills::host::claude_apply::skills` 의 읽기 쪽)을 함수 단위로 고정한다.
// `dotskills apply` 를 부르지 않는다(그건 ds11a3). 실행·되돌림 시험은 apply_skills_run.rs.
// 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수를 읽거나 바꾸지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
mod common;
mod skills_common;

use common::sandbox;
use dotskills::host::claude_apply::skills::*;
use serde_json::json;
use skills_common::*;
use std::cmp::Ordering;
use std::collections::BTreeSet;
use std::path::Path;

fn sp(name: &str, source: &str) -> SkillSpec {
    SkillSpec {
        name: name.to_owned(),
        source: source.to_owned(),
    }
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|s| (*s).to_owned()).collect()
}

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

fn mk(dir: &Path, rel: &str, bytes: &[u8]) {
    write_bytes(&dir.join(rel), bytes);
}

fn code_of(r: &Result<SkillPlan, SkillPlanError>) -> String {
    match r {
        Ok(p) => format!("ok:{:?}", p.actions),
        Err(e) => e.code.to_owned(),
    }
}

// ---------------------------------------------------------------- 비교 트리 · 버전

#[test]
fn comparison_tree_exclusion_table() {
    let root = sandbox("ds11a2-tree");
    // A: 깊이 1 의 tests·reviews 가 폴더 → 제외. 제외 이름은 어느 깊이·어느 종류(파일/폴더)에서나 제외.
    let a = root.join("a");
    let keep = [
        ("SKILL.md", b"s".to_vec()),
        ("B.txt", b"B".to_vec()),
        ("a.txt", b"a".to_vec()),
        ("a/b/c.txt", b"c".to_vec()),
        ("한글/파일.md", "한".as_bytes().to_vec()),
        ("crlf.txt", b"a\r\nb\r\n".to_vec()),
        ("lf.txt", b"a\nb\n".to_vec()),
        ("bin.dat", vec![0, 255, 13, 10]),
        ("big.bin", vec![7u8; 1_100_000]), // 1MB 이상도 바이트 그대로
        ("empty.txt", vec![]),
        (".gitignore", b"g".to_vec()),
        (".github/w.yml", b"w".to_vec()),
        ("node_modules2/a", b"n".to_vec()),
        (".DS_Store2", b"d".to_vec()),
        ("Thumbs.db.bak", b"t".to_vec()),
        (".cache2/x", b"c".to_vec()),
        ("my.venv/z", b"z".to_vec()),
        ("a/tests/x.txt", b"depth2-tests".to_vec()),
        ("a/reviews/y.txt", b"depth2-reviews".to_vec()),
        ("tests2/x", b"t2".to_vec()),
        ("deep/er/tests/k.txt", b"depth3-tests".to_vec()),
    ];
    let mut skip: Vec<String> = vec![
        ".git/HEAD".into(),
        "sub/.git".into(), // 파일 이름이 .git
        "node_modules/x.js".into(),
        "deep/node_modules/y.js".into(),
        "deep/__pycache__/z.pyc".into(),
        ".pytest_cache/a".into(),
        ".mypy_cache/a".into(),
        ".ruff_cache/a".into(),
        ".venv/a".into(),
        ".cache/a".into(),
        "swap/.in_use/k.txt".into(),       // 폴더 이름이 제외 파일 이름
        "swap/node_modules".into(),        // 파일 이름이 제외 폴더 이름
        "swap/.git".into(),                // 파일 이름이 제외 폴더 이름
        "swap/Thumbs.db/inner.txt".into(), // 폴더 이름이 제외 파일 이름
        "tests/a.txt".into(),
        "reviews/r.md".into(),
        "onlyex/.git/HEAD".into(),
    ];
    for f in EXCLUDED_FILES {
        skip.push(f.to_owned());
        skip.push(format!("x/y/{f}"));
    }
    for (rel, bytes) in &keep {
        mk(&a, rel, bytes);
    }
    for rel in &skip {
        mk(&a, rel, b"skip");
    }
    std::fs::create_dir_all(a.join("empty/sub")).unwrap();
    let got = comparison_tree(&a).unwrap();
    let want: CompareTree = keep.iter().map(|(k, v)| ((*k).to_owned(), v.clone())).collect();
    assert_eq!(got, want, "A: 제외 이름·깊이 규칙");
    assert_eq!(got.keys().next().map(String::as_str), Some(".DS_Store2"), "바이트 순 정렬(점이 앞)");
    // 상수 표가 명세와 같다.
    assert_eq!(EXCLUDED_DIRS.len(), 8);
    assert_eq!(EXCLUDED_FILES.len(), 9);
    assert_eq!(ROOT_EXCLUDED_DIRS, ["tests", "reviews"]);

    // B: 깊이 1 의 tests·reviews 가 **파일**이면 포함한다.
    let b = root.join("b");
    mk(&b, "SKILL.md", b"s");
    mk(&b, "tests", b"file-tests");
    mk(&b, "reviews", b"file-reviews");
    let got = comparison_tree(&b).unwrap();
    let keys: Vec<&str> = got.keys().map(String::as_str).collect();
    assert_eq!(keys, ["SKILL.md", "reviews", "tests"], "B: 같은 이름 파일은 포함");

    // C: 이름이 정확히 `tests`·`reviews` 가 아니면(대소문자가 다르면) 포함한다.
    let c = root.join("c");
    mk(&c, "Tests/x.txt", b"x");
    mk(&c, "Reviews/y.txt", b"y");
    let got = comparison_tree(&c).unwrap();
    let keys: Vec<&str> = got.keys().map(String::as_str).collect();
    assert_eq!(keys, ["Reviews/y.txt", "Tests/x.txt"], "C: 대소문자 구분");

    // 읽을 수 없으면 Err.
    assert!(comparison_tree(&root.join("nope")).is_err(), "없는 폴더");
    assert!(comparison_tree(&a.join("SKILL.md")).is_err(), "폴더가 아닌 경로");
}

#[test]
fn comparison_tree_never_follows_links() {
    // 정션(Windows `mklink /J`) / 심볼릭 링크(그 밖). 파일 심볼릭 링크는 Windows 에서 관리자 권한이 있어야 만들 수 있어
    // 디렉터리 링크로 대표한다. 링크는 트리에 넣지 않고 안으로 내려가지도 않는다.
    let root = sandbox("ds11a2-treelink");
    let ext = root.join("ext target");
    mk(&ext, "secret.txt", b"secret");
    let d = root.join("skill");
    mk(&d, "SKILL.md", b"s");
    mk(&d, "sub/ok.txt", b"ok");
    mk_dir_link(&d.join("lnk"), &ext);
    mk_dir_link(&d.join("sub/lnk2"), &ext);
    let got = comparison_tree(&d).unwrap();
    let keys: Vec<&str> = got.keys().map(String::as_str).collect();
    assert_eq!(keys, ["SKILL.md", "sub/ok.txt"]);
    assert!(ext.join("secret.txt").exists(), "링크 대상은 그대로");
}

#[test]
fn compare_versions_table() {
    use Ordering::*;
    let huge_a = "18446744073709551616"; // u64::MAX + 1
    let huge_b = "18446744073709551615";
    let (big_a, big_b) = (format!("{huge_a}.1"), format!("{huge_b}.9"));
    let known = [
        ("1.3", "1.3.0", Equal),
        ("1", "1.0.0", Equal),
        ("0", "0.0.0.0", Equal),
        ("1.10.0", "1.9.0", Greater),
        ("1.9.0", "1.10.0", Less),
        ("1.0.1", "1", Greater),
        ("2", "10", Less),
        ("01.2", "1.2", Equal),
        ("1.03", "1.3", Equal),
        ("1.2.3.4.5", "1.2.3.4.6", Less),
        ("1.2", "1.2.0.0.1", Less),
        (huge_a, huge_b, Greater),
        (big_a.as_str(), big_b.as_str(), Greater),
        ("007", "7", Equal),
    ];
    for (a, b, want) in known {
        assert_eq!(compare_versions(a, b), Some(want), "{a} vs {b}");
        assert_eq!(compare_versions(b, a), Some(want.reverse()), "{b} vs {a}");
    }
    let unknown = [
        "", "v1.2.0", "V1", "1.3.3-beta", "1.2+5", "1..2", "1.", ".1", "1.2.", " 1.2", "1.2 ", "1.2\n", "\n1.2",
        "1,2", "-1", "+1", "1.2.x", "x", "١.٢", "１.２", "1_000", "1e3", "0x10",
    ];
    for u in unknown {
        assert_eq!(compare_versions(u, "1.0"), None, "{u:?} 는 알 수 없음");
        assert_eq!(compare_versions("1.0", u), None, "{u:?} 는 알 수 없음");
    }
}

#[test]
fn version_of_plugin_json_table() {
    let root = sandbox("ds11a2-verof");
    let mut bom_json = vec![0xef, 0xbb, 0xbf];
    bom_json.extend_from_slice(br#"{"version":"1.0"}"#);
    let rows = [
        ("plain", ".claude-plugin/plugin.json", br#"{"version":"1.3"}"#.to_vec(), Some("1.3")),
        ("three", ".claude-plugin/plugin.json", br#"{ "name": "x", "version": "1.10.0" }"#.to_vec(), Some("1.10.0")),
        ("single", ".claude-plugin/plugin.json", br#"{"version":"7"}"#.to_vec(), Some("7")),
        ("leading-zero-ok", ".claude-plugin/plugin.json", br#"{"version":"01.002"}"#.to_vec(), Some("01.002")),
        ("extras", ".claude-plugin/plugin.json", br#"{"a":1,"version":"2.0","b":[1,2]}"#.to_vec(), Some("2.0")),
        ("escaped-dot", ".claude-plugin/plugin.json", br#"{"version":"1\u002e2"}"#.to_vec(), Some("1.2")),
        ("dup-key-last-wins", ".claude-plugin/plugin.json", br#"{"version":"1.0","version":"2.0"}"#.to_vec(), Some("2.0")),
        ("v-prefix", ".claude-plugin/plugin.json", br#"{"version":"v1.2.0"}"#.to_vec(), None),
        ("prerelease", ".claude-plugin/plugin.json", br#"{"version":"1.3.3-beta"}"#.to_vec(), None),
        ("build", ".claude-plugin/plugin.json", br#"{"version":"1.2+5"}"#.to_vec(), None),
        ("empty-string", ".claude-plugin/plugin.json", br#"{"version":""}"#.to_vec(), None),
        ("leading-space", ".claude-plugin/plugin.json", br#"{"version":" 1.2"}"#.to_vec(), None),
        ("trailing-newline", ".claude-plugin/plugin.json", br#"{"version":"1.2\n"}"#.to_vec(), None),
        ("trailing-dot", ".claude-plugin/plugin.json", br#"{"version":"1."}"#.to_vec(), None),
        ("double-dot", ".claude-plugin/plugin.json", br#"{"version":"1..2"}"#.to_vec(), None),
        ("arabic-digits", ".claude-plugin/plugin.json", "{\"version\":\"١.٢\"}".as_bytes().to_vec(), None),
        ("fullwidth-digits", ".claude-plugin/plugin.json", "{\"version\":\"１.２\"}".as_bytes().to_vec(), None),
        ("number", ".claude-plugin/plugin.json", br#"{"version":1.3}"#.to_vec(), None),
        ("null", ".claude-plugin/plugin.json", br#"{"version":null}"#.to_vec(), None),
        ("array", ".claude-plugin/plugin.json", br#"{"version":["1.0"]}"#.to_vec(), None),
        ("object", ".claude-plugin/plugin.json", br#"{"version":{"v":"1.0"}}"#.to_vec(), None),
        ("bool", ".claude-plugin/plugin.json", br#"{"version":true}"#.to_vec(), None),
        ("missing-key", ".claude-plugin/plugin.json", br#"{"name":"x"}"#.to_vec(), None),
        ("capital-key", ".claude-plugin/plugin.json", br#"{"Version":"1.0"}"#.to_vec(), None),
        ("nested-only", ".claude-plugin/plugin.json", br#"{"meta":{"version":"3"}}"#.to_vec(), None),
        ("broken", ".claude-plugin/plugin.json", b"{".to_vec(), None),
        ("trailing-garbage", ".claude-plugin/plugin.json", br#"{"version":"1.0"} x"#.to_vec(), None),
        ("empty-file", ".claude-plugin/plugin.json", vec![], None),
        ("array-root", ".claude-plugin/plugin.json", br#"["1.0"]"#.to_vec(), None),
        ("bom-is-broken-json", ".claude-plugin/plugin.json", bom_json, None),
        ("codex-plugin-ignored", ".codex-plugin/plugin.json", br#"{"version":"1.0"}"#.to_vec(), None),
        ("wrong-file-name", ".claude-plugin/package.json", br#"{"version":"1.0"}"#.to_vec(), None),
    ];
    for (name, rel, bytes, want) in rows {
        let d = root.join(name);
        mk(&d, "SKILL.md", b"s");
        mk(&d, rel, &bytes);
        assert_eq!(version_of(&d).as_deref(), want, "{name}");
    }
    // 파일 없음 · plugin.json 이 폴더 · 스킬 폴더가 없음.
    let d = root.join("no-file");
    mk(&d, "SKILL.md", b"s");
    assert_eq!(version_of(&d), None, "no-file");
    let d = root.join("dir-named-plugin-json");
    std::fs::create_dir_all(d.join(".claude-plugin/plugin.json")).unwrap();
    assert_eq!(version_of(&d), None, "dir-named-plugin-json");
    assert_eq!(version_of(&root.join("nonexistent")), None, "nonexistent");
}

// ---------------------------------------------------------------- 계획

#[test]
fn fixture_plan_matches_original_expectation() {
    // 공용 `Ax::new` 와 같은 모양의 홈(공백·한글 경로): codemap 낡음 · dual-track 일치 · 목록 밖 3 · 숨김 폴더 · 파일.
    let want = strs(&[
        "update-skill codemap",
        "archive-skill heretic",
        "archive-skill synced",
        "archive-skill youtube-research",
    ]);
    for (tag, home_name) in [("p1", "home dir"), ("p2", "한글 홈 ★")] {
        let fx = Fx::with_home(tag, home_name);
        let (home_before, repo_before) = (fx.home_tree(), fx.repo_tree());
        let plan = fx.plan_ok();
        assert_eq!(plan.actions, want, "{home_name}");
        assert_eq!(plan.steps.len(), plan.actions.len(), "동작 줄과 단계는 일대일");
        assert_eq!(plan.skills_dir, fx.skills());
        assert_eq!(plan.archive_dir, fx.archive());
        assert_eq!(fx.home_tree(), home_before, "{home_name}: 계획은 아무것도 쓰지 않는다");
        assert_eq!(fx.repo_tree(), repo_before, "{home_name}: 소스는 그대로");
        assert!(!fx.archive().exists(), "계획이 보관 폴더를 만들었다");
        // 입력 순서와 상관없이 같은 계획, 되풀이해도 같다.
        let mut rev = fx.specs();
        rev.reverse();
        let again = plan_skills(&fx.repo, &fx.home, &rev, &fx.enabled()).unwrap();
        assert_eq!(again, plan, "{home_name}: 입력 순서 무관");
        assert_eq!(fx.plan_ok(), plan, "{home_name}: 결정적");
    }
}

#[test]
fn install_specs_and_enabled_names() {
    let fx = Fx::new("specs");
    let mut a = active_json();
    let extra = |hosts: serde_json::Value| {
        json!({ "source": "skills/x", "hosts": hosts, "required": false, "triggers": [] })
    };
    a["skills"]["alpha-extra"] = extra(json!({ "claude": "skills-dir" }));
    a["skills"]["codex-only"] = extra(json!({ "codex": "skills-dir" }));
    a["skills"]["mixed"] = extra(json!({ "claude": "plugin", "codex": "skills-dir" }));
    a["skills"]["alpha-extra"]["source"] = json!("skills/alpha-extra");
    std::fs::write(
        fx.repo.join("active.json"),
        serde_json::to_string_pretty(&a).unwrap(),
    )
    .unwrap();
    let active = fx.active();
    let specs = install_specs(&active);
    assert_eq!(
        specs,
        vec![
            sp("alpha-extra", "skills/alpha-extra"),
            sp("codemap", "skills/codemap"),
            sp("dual-track", "plugins/dual-track"),
        ],
        "claude == skills-dir 만, 이름 바이트 순"
    );
    // 정본 이름 집합은 소문자.
    let mut act = active.clone();
    act.core.push("Mixed-Case".into());
    act.official.push("GitHub2".into());
    let e = enabled_lowercase(&act);
    for want in ["codemap", "dual-track", "superpowers", "github", "mixed-case", "github2"] {
        assert!(e.contains(want), "{want} ∈ E: {e:?}");
    }
    assert!(!e.contains("Mixed-Case") && !e.contains("GitHub2"), "{e:?}");
    assert!(!e.contains("alpha-extra"), "core·official·local 밖의 스킬은 E 가 아니다");
    // E 밖의 설치 후보는 무시한다(소스가 틀려도 오류가 아니다). 설치하자마자 보관하는 모순을 만들지 않는다.
    let mut specs = fx.specs();
    specs.push(sp("outsider", "../not-a-valid-source"));
    let plan = plan_skills(&fx.repo, &fx.home, &specs, &fx.enabled()).unwrap();
    assert!(plan.actions.iter().all(|l| !l.contains("outsider")), "{:?}", plan.actions);
    assert_eq!(plan.actions[0], "update-skill codemap");
}

struct Row {
    name: &'static str,
    src: (Option<&'static str>, &'static str),
    dest: D,
    tweak: fn(&Path),
    want: &'static str,
}

#[derive(Clone, Copy)]
enum D {
    Absent,
    Empty,
    Skill(Option<&'static str>, &'static str),
}

fn noop(_: &Path) {}
fn add_excluded(d: &Path) {
    mk(d, "node_modules/p/i.js", b"x");
    mk(d, "tests/old.txt", b"x");
    mk(d, "reviews/old.txt", b"x");
    mk(d, ".git/HEAD", b"x");
    mk(d, ".DS_Store", b"x");
    mk(d, ".in_use", b"x");
    mk(d, "deep/__pycache__/a.pyc", b"x");
}
fn add_extra_file(d: &Path) {
    mk(d, "lib/extra.txt", b"extra");
}
fn crlf_skill_md(d: &Path) {
    let p = d.join("SKILL.md");
    let s = std::fs::read_to_string(&p).unwrap().replace('\n', "\r\n");
    std::fs::write(p, s).unwrap();
}

#[test]
fn install_update_noop_decision_table() {
    let rows = [
        Row { name: "absent", src: (Some("1.0"), "m"), dest: D::Absent, tweak: noop, want: "install" },
        Row { name: "absent-unknown-src-version", src: (None, "m"), dest: D::Absent, tweak: noop, want: "install" },
        Row { name: "equal", src: (Some("1.0"), "m"), dest: D::Skill(Some("1.0"), "m"), tweak: noop, want: "none" },
        Row { name: "equal-no-versions", src: (None, "m"), dest: D::Skill(None, "m"), tweak: noop, want: "none" },
        Row { name: "equal-with-excluded-extras", src: (Some("1.0"), "m"), dest: D::Skill(Some("1.0"), "m"), tweak: add_excluded, want: "none" },
        Row { name: "older", src: (Some("2.0.0"), "m"), dest: D::Skill(Some("1.9.0"), "o"), tweak: noop, want: "update" },
        Row { name: "numeric-not-lexical", src: (Some("1.10.0"), "m"), dest: D::Skill(Some("1.9.0"), "o"), tweak: noop, want: "update" },
        Row { name: "shorter-dest", src: (Some("1.3.1"), "m"), dest: D::Skill(Some("1.3"), "o"), tweak: noop, want: "update" },
        Row { name: "one-vs-1.0.1", src: (Some("1.0.1"), "m"), dest: D::Skill(Some("1"), "o"), tweak: noop, want: "update" },
        Row { name: "leading-zero-dest", src: (Some("1.1"), "m"), dest: D::Skill(Some("01.0"), "o"), tweak: noop, want: "update" },
        Row { name: "older-with-excluded-extras", src: (Some("2.0.0"), "m"), dest: D::Skill(Some("1.0.0"), "m"), tweak: add_excluded, want: "update" },
        Row { name: "dest-higher", src: (Some("1.9.0"), "m"), dest: D::Skill(Some("2.0.0"), "o"), tweak: noop, want: "local-modification" },
        Row { name: "dest-higher-numeric", src: (Some("1.9.0"), "m"), dest: D::Skill(Some("1.10.0"), "o"), tweak: noop, want: "local-modification" },
        Row { name: "same-version-differs", src: (Some("1.0"), "m"), dest: D::Skill(Some("1.0"), "o"), tweak: noop, want: "local-modification" },
        Row { name: "same-version-different-spelling", src: (Some("1.3.0"), "m"), dest: D::Skill(Some("1.3"), "m"), tweak: noop, want: "local-modification" },
        Row { name: "dest-unknown-version", src: (Some("2.0"), "m"), dest: D::Skill(None, "o"), tweak: noop, want: "local-modification" },
        Row { name: "src-unknown-version", src: (None, "m"), dest: D::Skill(Some("1.0"), "o"), tweak: noop, want: "local-modification" },
        Row { name: "both-unknown", src: (None, "m"), dest: D::Skill(None, "o"), tweak: noop, want: "local-modification" },
        Row { name: "dest-v-prefix", src: (Some("2.0"), "m"), dest: D::Skill(Some("v1.0"), "o"), tweak: noop, want: "local-modification" },
        Row { name: "dest-prerelease", src: (Some("2.0"), "m"), dest: D::Skill(Some("1.0-beta"), "o"), tweak: noop, want: "local-modification" },
        Row { name: "same-version-extra-file", src: (Some("1.0"), "m"), dest: D::Skill(Some("1.0"), "m"), tweak: add_extra_file, want: "local-modification" },
        Row { name: "same-version-crlf-edit", src: (Some("1.0"), "m"), dest: D::Skill(Some("1.0"), "m"), tweak: crlf_skill_md, want: "local-modification" },
        Row { name: "empty-dest-folder", src: (Some("1.0"), "m"), dest: D::Empty, tweak: noop, want: "local-modification" },
    ];
    for r in rows {
        let root = sandbox(&format!("ds11a2-dec-{}", r.name));
        let (repo, home) = (root.join("repo"), root.join("home"));
        let src = repo.join("skills/s");
        skill_at(&src, "s", r.src.1, r.src.0);
        mk(&src, "tests/t.txt", b"excluded");
        mk(&src, "node_modules/x.js", b"excluded");
        let skills = home.join(".claude/skills");
        std::fs::create_dir_all(&skills).unwrap();
        let dest = skills.join("s");
        match r.dest {
            D::Absent => {}
            D::Empty => std::fs::create_dir_all(&dest).unwrap(),
            D::Skill(v, marker) => skill_at(&dest, "s", marker, v),
        }
        if !matches!(r.dest, D::Absent) {
            (r.tweak)(&dest);
        }
        let before = tree(&home);
        let res = plan_skills(&repo, &home, &[sp("s", "skills/s")], &set(&["s"]));
        match r.want {
            "install" => assert_eq!(res.unwrap().actions, strs(&["install-skill s"]), "{}", r.name),
            "update" => assert_eq!(res.unwrap().actions, strs(&["update-skill s"]), "{}", r.name),
            "none" => {
                let p = res.unwrap();
                assert!(p.actions.is_empty() && p.steps.is_empty(), "{}: {:?}", r.name, p.actions);
            }
            code => assert_eq!(res.as_ref().err().map(|e| e.code), Some(code), "{}: {}", r.name, code_of(&res)),
        }
        assert_eq!(tree(&home), before, "{}: 계획은 쓰지 않는다", r.name);
    }
}

#[test]
fn local_modification_diff_lines() {
    let root = sandbox("ds11a2-diff");
    let (repo, home) = (root.join("repo"), root.join("home"));
    let skills = home.join(".claude/skills");
    // s1: 버전이 같고 내용이 다르다 → 막힘. 기호 + (소스에만) · - (설치본에만) · ~ (내용 다름).
    let s1 = repo.join("skills/s1");
    skill_at(&s1, "s1", "src", Some("1.0"));
    mk(&s1, "a.txt", b"src-a");
    mk(&s1, "a/z", b"only-src");
    mk(&s1, "same.txt", b"same");
    mk(&s1, "x/tests/same2", b"same2");
    mk(&s1, "tests/ignored", b"excluded");
    mk(&s1, "kind", b"file-in-src");
    mk(&s1, "한글.md", "소스만".as_bytes());
    std::fs::create_dir_all(s1.join("onlysrc-emptydir")).unwrap();
    let d1 = skills.join("s1");
    skill_at(&d1, "s1", "dest", Some("1.0"));
    mk(&d1, "a.txt", b"dest-a");
    mk(&d1, "B", b"only-dest");
    mk(&d1, "same.txt", b"same");
    mk(&d1, "x/tests/same2", b"same2");
    mk(&d1, "node_modules/q", b"excluded");
    mk(&d1, "tests/old", b"excluded");
    mk(&d1, "kind/inner", b"dir-in-dest");
    mk(&d1, "lib/extra.txt", b"only-dest");
    mk(&d1, "zz/deep/f", b"only-dest");
    std::fs::create_dir_all(d1.join("onlydest-emptydir")).unwrap();
    // s2: 설치본 버전이 더 높다 → 막힘(plugin.json 도 ~).
    let s2 = repo.join("skills/s2");
    skill_at(&s2, "s2", "src", Some("1.0"));
    let d2 = skills.join("s2");
    skill_at(&d2, "s2", "dest", Some("2.0"));
    // ok: 갱신 가능하지만 다른 스킬이 막혀 있으면 아무것도 계획하지 않는다(전부 아니면 전무).
    let ok = repo.join("skills/ok");
    skill_at(&ok, "ok", "src", Some("2.0"));
    skill_at(&skills.join("ok"), "ok", "old", Some("1.0"));
    let specs = [sp("s2", "skills/s2"), sp("ok", "skills/ok"), sp("s1", "skills/s1")];
    let before = tree(&home);
    let err = plan_skills(&repo, &home, &specs, &set(&["s1", "s2", "ok"])).unwrap_err();
    assert_eq!(err.code, "local-modification");
    assert!(!err.message.is_empty());
    let want = strs(&[
        "diff s1 - B",
        "diff s1 ~ SKILL.md",
        "diff s1 ~ a.txt",
        "diff s1 + a/z",
        "diff s1 + kind",
        "diff s1 - kind/inner",
        "diff s1 - lib/extra.txt",
        "diff s1 - zz/deep/f",
        "diff s1 + 한글.md",
        "diff s2 ~ .claude-plugin/plugin.json",
        "diff s2 ~ SKILL.md",
    ]);
    assert_eq!(err.diff, want, "스킬 이름 순, 상대 경로 바이트 순, 파일만");
    assert_eq!(tree(&home), before, "아무것도 쓰지 않는다");
    // 다른 오류 코드는 diff 줄이 없다.
    let e2 = plan_skills(&repo, &home, &[sp("s1", "../x")], &set(&["s1"])).unwrap_err();
    assert_eq!((e2.code, e2.diff.len()), ("source-invalid", 0));
}

#[test]
fn source_checks_table() {
    let root = sandbox("ds11a2-src");
    let (repo, home) = (root.join("repo"), root.join("home"));
    skill_at(&repo.join("skills/codemap"), "codemap", "c", Some("1.0"));
    mk(&repo, "skills/afile", b"not a folder");
    let invalid = [
        "", ".", "..", "/skills/codemap", "//server/share/codemap", "C:/skills/codemap", "c:\\skills\\codemap",
        "\\skills\\codemap", "../skills/codemap", "skills/../skills/codemap", "./skills/codemap", "skills/./codemap",
        "skills//codemap", "skills\\codemap", "skills/codemap/", "skills/codemap/..", "marketplace:superpowers@claude-plugins-official",
    ];
    for s in invalid {
        let r = plan_skills(&repo, &home, &[sp("codemap", s)], &set(&["codemap"]));
        assert_eq!(r.as_ref().err().map(|e| e.code), Some("source-invalid"), "{s:?}: {}", code_of(&r));
    }
    let missing = ["skills/nope", "nope", "skills/afile", "skills/codemap/SKILL.md", "skills/codemap/nope"];
    for s in missing {
        let r = plan_skills(&repo, &home, &[sp("codemap", s)], &set(&["codemap"]));
        assert_eq!(r.as_ref().err().map(|e| e.code), Some("source-missing"), "{s:?}: {}", code_of(&r));
        assert!(r.unwrap_err().message.contains("codemap"), "메시지에 스킬 이름");
    }
    let ok = plan_skills(&repo, &home, &[sp("codemap", "skills/codemap")], &set(&["codemap"])).unwrap();
    assert_eq!(ok.actions, strs(&["install-skill codemap"]));
    // 소스가 폴더로 가는 링크면 폴더로 본다(따라감). 끊어진 링크는 없는 소스다.
    mk_dir_link(&repo.join("skills/linked-src"), &repo.join("skills/codemap"));
    let r = plan_skills(&repo, &home, &[sp("codemap", "skills/linked-src")], &set(&["codemap"]));
    assert_eq!(r.unwrap().actions, strs(&["install-skill codemap"]), "폴더 링크 소스");
    let gone = repo.join("skills/gone-target");
    std::fs::create_dir_all(&gone).unwrap();
    mk_dir_link(&repo.join("skills/dangling-src"), &gone);
    std::fs::remove_dir_all(&gone).unwrap();
    let r = plan_skills(&repo, &home, &[sp("codemap", "skills/dangling-src")], &set(&["codemap"]));
    assert_eq!(r.as_ref().err().map(|e| e.code), Some("source-missing"), "끊어진 링크 소스: {}", code_of(&r));
    assert!(!home.exists(), "소스 검사는 홈을 만들지 않는다");
}

#[test]
fn error_precedence_in_plan() {
    // source-invalid → source-missing → dest-is-link → archive-name-too-long → local-modification. 앞의 오류가 이긴다.
    let fx = Fx::new("prec");
    let long = "a".repeat(254);
    // local-modification: 설치본 codemap 이 소스보다 높다.
    write_text(
        &fx.skills().join("codemap/.claude-plugin/plugin.json"),
        "{ \"version\": \"3.0.0\" }",
    );
    // archive-name-too-long: 254 바이트 폴더 + 보관 폴더에 같은 이름 → `.2` 를 붙이면 256 바이트.
    write_text(&fx.skills().join(&long).join("x.txt"), "x");
    std::fs::create_dir_all(fx.archive().join(&long)).unwrap();
    // dest-is-link: dual-track 을 링크로 바꾼다.
    let lt = fx.root.join("link target");
    write_text(&lt.join("SKILL.md"), "x");
    std::fs::remove_dir_all(fx.skills().join("dual-track")).unwrap();
    mk_dir_link(&fx.skills().join("dual-track"), &lt);
    let before = fx.home_tree();
    let mut all = fx.specs();
    all.push(sp("ghost", "skills/ghost"));
    all.push(sp("bad", "../x"));
    let enabled = {
        let mut e = fx.enabled();
        e.insert("ghost".into());
        e.insert("bad".into());
        e
    };
    let step = |specs: Vec<SkillSpec>, code: &str, needle: &str| {
        let r = plan_skills(&fx.repo, &fx.home, &specs, &enabled);
        let e = r.as_ref().err().unwrap_or_else(|| panic!("{code}: {}", code_of(&r)));
        assert_eq!(e.code, code, "{needle}");
        assert!(e.message.contains(needle), "{code}: 메시지에 {needle}: {}", e.message);
        assert_eq!(fx.home_tree(), before, "{code}: 오류 때 쓰지 않는다");
    };
    step(all.clone(), "source-invalid", "bad");
    all.pop();
    step(all.clone(), "source-missing", "ghost");
    all.pop();
    step(all.clone(), "dest-is-link", "dual-track");
    step(vec![sp("codemap", "skills/codemap")], "archive-name-too-long", &long);
    // 긴 폴더를 치우면 local-modification 이 나온다.
    std::fs::remove_dir_all(fx.skills().join(&long)).unwrap();
    std::fs::remove_dir_all(fx.archive()).unwrap();
    let r = plan_skills(&fx.repo, &fx.home, &[sp("codemap", "skills/codemap")], &enabled);
    assert_eq!(r.as_ref().err().map(|e| e.code), Some("local-modification"), "{}", code_of(&r));
}

#[test]
fn dest_lookup_case_and_link_refusal() {
    // (a) 목적지 = 소문자 이름이 n 인 기존 폴더. 갱신해도 기존 폴더 이름을 그대로 쓴다.
    let fx = Fx::new("dest1");
    std::fs::rename(fx.skills().join("dual-track"), fx.skills().join("Dual-Track")).unwrap();
    let plan = fx.plan_ok();
    assert!(
        plan.actions.iter().all(|l| !l.to_lowercase().contains("dual-track")),
        "대소문자만 다른 폴더도 정본 안: 보관도 설치도 아님: {:?}",
        plan.actions
    );
    write_text(&fx.skills().join("Dual-Track/.claude-plugin/plugin.json"), "{ \"version\": \"1.0.0\" }");
    write_text(&fx.skills().join("Dual-Track/SKILL.md"), "옛 내용");
    let plan = fx.plan_ok();
    assert!(plan.actions.contains(&"update-skill dual-track".to_owned()), "{:?}", plan.actions);
    let run = run_plan(&plan, None).unwrap();
    commit(run);
    let t = fx.home_tree();
    assert!(t.contains_key(".claude/skills/Dual-Track/SKILL.md"), "기존 폴더 이름 유지");
    assert!(
        !t.keys().any(|k| k.starts_with(".claude/skills/dual-track/")),
        "같은 이름의 폴더를 하나 더 만들었다"
    );
    let src = fx.repo_tree();
    assert_eq!(t[".claude/skills/Dual-Track/lib/a.mjs"], src["plugins/dual-track/lib/a.mjs"]);

    // (b) 목적지가 링크면(내용이 같아도, 달라도) dest-is-link. 링크 대상은 건드리지 않는다.
    for (tag, same_content) in [("dest2", true), ("dest3", false)] {
        let fx = Fx::new(tag);
        let lt = fx.root.join("링크 대상");
        if same_content {
            let src = fx.repo_tree();
            for rel in ["SKILL.md", ".claude-plugin/plugin.json", "lib/a.mjs"] {
                write_bytes(&lt.join(rel), &src[&format!("plugins/dual-track/{rel}")]);
            }
        } else {
            write_text(&lt.join("SKILL.md"), "다른 내용");
        }
        std::fs::remove_dir_all(fx.skills().join("dual-track")).unwrap();
        mk_dir_link(&fx.skills().join("dual-track"), &lt);
        let (before, lt_before) = (fx.home_tree(), tree(&lt));
        let r = fx.plan();
        let e = r.as_ref().err().unwrap_or_else(|| panic!("{tag}: {}", code_of(&r)));
        assert_eq!(e.code, "dest-is-link", "{tag}");
        assert!(e.message.contains("dual-track"));
        assert_eq!(fx.home_tree(), before, "{tag}");
        assert_eq!(tree(&lt), lt_before, "{tag}: 링크 대상에 쓰지 않는다");
    }
}

#[test]
fn archive_selection_rules() {
    let fx = Fx::new("sel");
    let cs = fx.skills();
    for d in ["-lead", "Zeta", "bare", "my skill", "x.y", "한글스킬", "superpowers", "GitHub", "..dots"] {
        write_text(&cs.join(d).join("data.txt"), "x");
    }
    write_text(&cs.join("notes"), "폴더가 아닌 파일(확장자 없음)");
    write_text(&cs.join("SKILL.md"), "스킬 루트의 파일");
    let before = fx.home_tree();
    let mut specs = fx.specs();
    specs.push(sp("outsider", "../not-valid-but-ignored")); // E 밖: 무시
    let plan = plan_skills(&fx.repo, &fx.home, &specs, &fx.enabled()).unwrap();
    assert_eq!(
        plan.actions,
        strs(&[
            "update-skill codemap",
            "archive-skill -lead",
            "archive-skill Zeta",
            "archive-skill bare",
            "archive-skill heretic",
            "archive-skill my skill",
            "archive-skill synced",
            "archive-skill x.y",
            "archive-skill youtube-research",
            "archive-skill 한글스킬",
        ]),
        "폴더(소문자 이름 ∉ E, 점으로 시작 안 함)만, 폴더 이름 바이트 순. 파일·숨김·E 안(대소문자 무시)은 그대로"
    );
    assert_eq!(fx.home_tree(), before);
}

#[test]
fn archive_suffix_smallest_free_number() {
    let fx = Fx::new("suffix");
    let (cs, ar) = (fx.skills(), fx.archive());
    for d in ["big", "v.2"] {
        write_text(&cs.join(d).join("x.txt"), "x");
    }
    // 이미 있는 보관 이름(폴더든 파일이든 세어진다).
    for d in ["heretic", "synced.2", "youtube-research", "youtube-research.3", "big", "v.2"] {
        write_text(&ar.join(d).join("old.txt"), "old");
    }
    write_text(&ar.join("synced"), "파일");
    write_text(&ar.join("synced.3"), "파일");
    for n in 2..=10 {
        std::fs::create_dir_all(ar.join(format!("big.{n}"))).unwrap();
    }
    let before = fx.home_tree();
    let plan = fx.plan_ok();
    assert_eq!(
        plan.actions,
        strs(&[
            "update-skill codemap",
            "archive-skill big as big.11",
            "archive-skill heretic as heretic.2",
            "archive-skill synced as synced.4",
            "archive-skill v.2 as v.2.2",
            "archive-skill youtube-research as youtube-research.2",
        ]),
        "가장 작은 빈 N ≥ 2(수로 센다: big.10 다음 big.11)"
    );
    assert_eq!(fx.home_tree(), before);
}

#[test]
fn archive_name_255_byte_limit() {
    // (폴더 이름, 보관 폴더에 같은 이름이 이미 있는가(그리고 .2 .. .K 까지 채울 K), 기대: 보관 이름 또는 None=오류)
    let korean = |n: usize| "한".repeat(n);
    let a = |n: usize| "a".repeat(n);
    let rows = [
        (a(255), 0, Some(a(255))),
        (a(253), 1, Some(format!("{}.2", a(253)))),
        (a(254), 1, None),
        (a(255), 1, None),
        (korean(85), 0, Some(korean(85))),
        (korean(84), 1, Some(format!("{}.2", korean(84)))),
        (korean(85), 1, None),
        (format!("{}a", korean(84)), 1, Some(format!("{}a.2", korean(84)))),
        (format!("{}aa", korean(84)), 1, None),
        (a(252), 10, Some(format!("{}.11", a(252)))),   // 252 + ".11" = 255
        (a(253), 9, None),                              // .2 는 맞지만 가장 작은 빈 번호가 .10 → 256
        (a(252), 9, Some(format!("{}.10", a(252)))),    // 252 + ".10" = 255
    ];
    for (i, (name, taken, want)) in rows.into_iter().enumerate() {
        let root = sandbox(&format!("ds11a2-long-{i}"));
        let (repo, home) = (root.join("repo"), root.join("home"));
        std::fs::create_dir_all(&repo).unwrap();
        let (cs, ar) = (home.join(".claude/skills"), home.join(".claude/skills-archive"));
        write_text(&cs.join(&name).join("x.txt"), "x");
        if taken >= 1 {
            std::fs::create_dir_all(ar.join(&name)).unwrap();
            for n in 2..=taken {
                std::fs::create_dir_all(ar.join(format!("{name}.{n}"))).unwrap();
            }
        }
        let before = tree(&home);
        let r = plan_skills(&repo, &home, &[], &BTreeSet::new());
        match want {
            Some(arch) => {
                let line = if arch == name {
                    format!("archive-skill {name}")
                } else {
                    format!("archive-skill {name} as {arch}")
                };
                assert_eq!(r.unwrap().actions, vec![line], "row {i}");
            }
            None => {
                let e = r.as_ref().err().unwrap_or_else(|| panic!("row {i}: {}", code_of(&r)));
                assert_eq!(e.code, "archive-name-too-long", "row {i}");
                let head: String = name.chars().take(10).collect();
                assert!(e.message.contains(&head), "row {i}: 메시지에 폴더 이름");
            }
        }
        assert_eq!(tree(&home), before, "row {i}: 쓰기 전 검사");
    }
}

#[test]
fn plan_on_missing_dirs_writes_nothing() {
    let both = strs(&["install-skill codemap", "install-skill dual-track"]);
    // (a) .claude 가 없다. (b) .claude 만 있다. (c) skills 가 빈 폴더. (d) 홈 폴더 자체가 없다.
    let fx = Fx::bare("miss1");
    assert!(fx.home_tree().is_empty());
    assert_eq!(fx.plan_ok().actions, both, "a");
    assert!(fx.home_tree().is_empty(), "a: 만들지 않는다");
    write_text(&fx.claude().join("settings.json"), "{}");
    let before = fx.home_tree();
    assert_eq!(fx.plan_ok().actions, both, "b");
    assert_eq!(fx.home_tree(), before, "b");
    assert!(!fx.skills().exists());
    std::fs::create_dir_all(fx.skills()).unwrap();
    let before = fx.home_tree();
    assert_eq!(fx.plan_ok().actions, both, "c");
    assert_eq!(fx.home_tree(), before, "c");
    let nohome = fx.root.join("no such home");
    let p = plan_skills(&fx.repo, &nohome, &fx.specs(), &fx.enabled()).unwrap();
    assert_eq!(p.actions, both, "d");
    assert!(!nohome.exists(), "d: 홈을 만들지 않는다");
}

#[test]
fn install_lines_sorted_by_name_bytes() {
    let root = sandbox("ds11a2-sort");
    let (repo, home) = (root.join("repo"), root.join("home"));
    let names = ["b", "a", "a-b", "한글", "Zed", "_u"];
    let mut specs = vec![];
    for n in names {
        skill_at(&repo.join(format!("skills/{n}")), n, "d", Some("1.0"));
        specs.push(sp(n, &format!("skills/{n}")));
    }
    let enabled: BTreeSet<String> = names.iter().map(|n| n.to_lowercase()).collect();
    let plan = plan_skills(&repo, &home, &specs, &enabled).unwrap();
    assert_eq!(
        plan.actions,
        strs(&[
            "install-skill Zed",
            "install-skill _u",
            "install-skill a",
            "install-skill a-b",
            "install-skill b",
            "install-skill 한글",
        ])
    );
}

