// ds12b1 계약 시험: 스킬 설치·갱신·보관 라이브러리(`claude_apply::skills`)를 홈 아래 호스트 폴더 이름(`.claude` / `.codex`)으로 일반화한다.
// `install_specs_for(active, host)` 와 `plan_skills_in(repo, home, host_dir, specs, enabled)` 의 Codex 쪽 동작을 함수 단위로 고정하고,
// 기존 `plan_skills` 가 `.claude` 에서 그대로임을 대조군으로 확인한다. 실행·되돌림(`run_plan`·`commit`·`rollback`)은 계획이 담은 경로로 동작한다.
// 임시 폴더는 `target/tmp` 아래뿐이고 실제 홈의 .claude·.codex 는 읽지도 쓰지도 않는다. 구현 과제는 이 파일을 고칠 수 없다.

use crate::apply_common;
use crate::apply_common::{fwd, skill_at, tree, write_text, Ax, Tree, V_CM_REPO, V_DT_REPO};
use dotskills::host::claude_apply::skills::*;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------- 공용 도구(이 파일 안)

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

fn sp(name: &str, source: &str) -> SkillSpec {
    SkillSpec { name: name.to_owned(), source: source.to_owned() }
}

/// `dir` 직계 항목 이름(바이트 순). 폴더가 없으면 빈 목록.
fn names(dir: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut v: Vec<String> = rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

/// `dir` 직계 항목 가운데 `.dotskills-tmp-` 로 시작하는 이름.
fn tmp_names(dir: &Path) -> Vec<String> {
    names(dir).into_iter().filter(|n| n.starts_with(".dotskills-tmp-")).collect()
}

/// 파일 목록(상대 경로, 글)에서 기대 트리를 손으로 만든다(부모 폴더 키는 끝 `/`).
fn want(files: &[(&str, &str)]) -> Tree {
    let mut t = Tree::new();
    for (k, v) in files {
        t.insert((*k).to_owned(), v.as_bytes().to_vec());
        let parts: Vec<&str> = k.split('/').collect();
        let mut acc = String::new();
        for p in &parts[..parts.len() - 1] {
            acc.push_str(p);
            acc.push('/');
            t.insert(acc.clone(), vec![]);
        }
    }
    t
}

/// 저장소 skills/codemap 의 비교 트리 기대값(리터럴). `extra` 는 이 시험이 소스에 더한 포함 대상 파일.
fn want_codemap(extra: &[(&str, &str)]) -> Tree {
    let mut files = vec![
        ("SKILL.md", "---\nname: codemap\ndescription: 코드 지도 codemap\n---\n본문 codemap\n"),
        (".claude-plugin/plugin.json", "{ \"name\": \"codemap\", \"version\": \"2.0.0\" }"),
        ("scripts/map.mjs", "export const map = 1;\n"),
    ];
    files.extend_from_slice(extra);
    want(&files)
}

/// 저장소 plugins/dual-track 의 비교 트리 기대값(리터럴).
fn want_dual_track() -> Tree {
    want(&[
        ("SKILL.md", "---\nname: dual-track\ndescription: dual-track 과제\n---\n본문 dual-track\n"),
        (".claude-plugin/plugin.json", "{ \"name\": \"dual-track\", \"version\": \"1.3.3\" }"),
        ("lib/a.mjs", "export const a = 1;\n"),
    ])
}

fn set_readonly(p: &Path, on: bool) {
    let mut perm = std::fs::metadata(p).unwrap().permissions();
    perm.set_readonly(on);
    std::fs::set_permissions(p, perm).unwrap();
}

/// 읽기 전용 속성이 켜진 일반 파일의 상대 경로 집합(링크는 따라가지 않는다).
fn readonly_files(root: &Path) -> BTreeSet<String> {
    fn walk(base: &Path, d: &Path, out: &mut BTreeSet<String>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            if md.file_type().is_symlink() {
                continue;
            }
            if md.is_dir() {
                walk(base, &e.path(), out);
            } else if md.permissions().readonly() {
                out.insert(e.path().strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = BTreeSet::new();
    walk(root, root, &mut out);
    out
}

#[cfg(unix)]
fn mode_of(md: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    md.permissions().mode() & 0o7777
}

#[cfg(not(unix))]
fn mode_of(md: &std::fs::Metadata) -> u32 {
    u32::from(md.is_file() && md.permissions().readonly())
}

/// 모든 항목(링크 제외)의 권한: unix 는 모드 비트, 그 밖은 일반 파일의 읽기 전용 여부.
fn modes(root: &Path) -> BTreeMap<String, u32> {
    fn walk(base: &Path, d: &Path, out: &mut BTreeMap<String, u32>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            if md.file_type().is_symlink() {
                continue;
            }
            let rel = e.path().strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            out.insert(rel, mode_of(&md));
            if md.is_dir() {
                walk(base, &e.path(), out);
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

/// 디렉터리 링크(Windows 는 정션, 그 밖은 심볼릭 링크).
#[cfg(windows)]
fn link_dir(link: &Path, target: &Path) {
    apply_common::mk_junction(link, target);
}

#[cfg(not(windows))]
fn link_dir(link: &Path, target: &Path) {
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(target, link).unwrap();
}

/// 홈 아래 어디에도 `.dotskills-tmp` 로 시작하는 임시 항목이 남지 않았는지.
fn assert_no_tmp_leftovers(home: &Path) {
    for k in tree(home, false).keys() {
        assert!(!k.split('/').any(|seg| seg.starts_with(".dotskills-tmp")), "임시 항목이 남았다: {k}");
    }
}

// ---- 가짜 저장소·홈: `Ax::new`(저장소 codemap 2.0.0 · dual-track 1.3.3, 홈 `.claude` 가 미끼로 채워져 있다)에 Codex 정본과 `.codex` 를 더한다.

fn codex_active() -> Value {
    let entry = |source: &str, claude: &str, codex: &str| {
        json!({ "source": source, "hosts": { "claude": claude, "codex": codex }, "required": true, "triggers": [] })
    };
    json!({
        "core": ["codemap", "dual-track", "superpowers"],
        "official": ["github"],
        "base_hooks": ["dotskills-wip", "github-rate"],
        "host_builtin": [],
        "projects": {},
        "skills": {
            "codemap": entry("skills/codemap", "skills-dir", "skills-dir"),
            "dual-track": entry("plugins/dual-track", "skills-dir", "skills-dir"),
            "superpowers": entry("marketplace:superpowers@claude-plugins-official", "plugin", "plugin")
        }
    })
}

/// `Ax::new` 에 Codex 도 `skills-dir` 로 받는 정본을 써 넣은 가짜 저장소·홈. `.codex` 는 아직 없다.
fn cx(tag: &str) -> Ax {
    let ax = Ax::new(tag);
    write_text(&ax.repo.join("active.json"), &serde_json::to_string_pretty(&codex_active()).unwrap());
    ax
}

fn codex_dir(ax: &Ax) -> PathBuf {
    ax.home.join(".codex")
}
fn cskills(ax: &Ax) -> PathBuf {
    codex_dir(ax).join("skills")
}
fn carchive(ax: &Ax) -> PathBuf {
    codex_dir(ax).join("skills-archive")
}

fn specs(ax: &Ax) -> Vec<SkillSpec> {
    install_specs_for(&ax.active(), "codex")
}
fn enabled(ax: &Ax) -> BTreeSet<String> {
    enabled_lowercase(&ax.active())
}
fn plan(ax: &Ax) -> Result<SkillPlan, SkillPlanError> {
    plan_skills_in(&ax.repo, &ax.home, ".codex", &specs(ax), &enabled(ax))
}
fn plan_ok(ax: &Ax) -> SkillPlan {
    plan(ax).unwrap_or_else(|e| panic!("plan failed: {e} {:?}", e.diff))
}

/// 저장소 codemap 과 같은 내용(비교 트리가 같다).
fn put_repo_codemap(dir: &Path) {
    skill_at(dir, "codemap", "코드 지도 codemap", Some(V_CM_REPO));
    write_text(&dir.join("scripts/map.mjs"), "export const map = 1;\n");
}
/// 저장소 dual-track 과 같은 내용.
fn put_repo_dual_track(dir: &Path) {
    skill_at(dir, "dual-track", "dual-track 과제", Some(V_DT_REPO));
    write_text(&dir.join("lib/a.mjs"), "export const a = 1;\n");
}
/// 낡은 codemap(1.9.0, 저장소에 없는 옛 파일 포함).
fn put_old_codemap(dir: &Path) {
    skill_at(dir, "codemap", "옛 codemap", Some("1.9.0"));
    write_text(&dir.join("scripts/old.mjs"), "옛 파일\n");
}

/// 정본과 어긋난 `.codex`: 낡은 codemap · dual-track 없음 · 목록 밖 스킬 2(heretic · synced) · 숨김 폴더 · 폴더 아닌 파일 · 설정 파일 둘.
fn fill_codex(ax: &Ax) {
    let cs = cskills(ax);
    put_old_codemap(&cs.join("codemap"));
    skill_at(&cs.join("heretic"), "heretic", "목록 밖", None);
    write_text(&cs.join("heretic/data/x.txt"), "데이터\n");
    skill_at(&cs.join("synced/abc"), "abc", "스킬이 아닌 묶음 폴더 안", None);
    write_text(&cs.join(".trash/t.txt"), "숨김 폴더\n");
    write_text(&cs.join("README.md"), "폴더가 아닌 파일\n");
    write_text(&codex_dir(ax).join("config.toml"), "model = \"x\"\n");
    write_text(&codex_dir(ax).join("AGENTS.md"), "# agents\n");
}

/// `fill_codex` + 읽기 전용 옛 파일.
fn full_fixture(tag: &str) -> Ax {
    let ax = cx(tag);
    fill_codex(&ax);
    set_readonly(&cskills(&ax).join("codemap/scripts/old.mjs"), true);
    ax
}

// ---------------------------------------------------------------- A. 선택

#[test]
fn install_specs_for_selects_by_host_without_mixing() {
    let ax = Ax::new("cx-spec");
    let mut a = apply_common::active_json();
    let extra = |name: &str, hosts: Value| {
        json!({ "source": format!("skills/{name}"), "hosts": hosts, "required": false, "triggers": [] })
    };
    a["skills"]["alpha"] = extra("alpha", json!({ "claude": "skills-dir" }));
    a["skills"]["beta"] = extra("beta", json!({ "codex": "skills-dir" }));
    a["skills"]["both"] = extra("both", json!({ "claude": "skills-dir", "codex": "skills-dir" }));
    a["skills"]["plug"] = extra("plug", json!({ "claude": "skills-dir", "codex": "plugin" }));
    a["skills"]["cplug"] = extra("cplug", json!({ "claude": "plugin", "codex": "skills-dir" }));
    write_text(&ax.repo.join("active.json"), &serde_json::to_string_pretty(&a).unwrap());
    let active = ax.active();
    fn pairs(v: &[SkillSpec]) -> Vec<(String, String)> {
        v.iter().map(|s| (s.name.clone(), s.source.clone())).collect()
    }
    let pair = |n: &str, s: &str| (n.to_owned(), s.to_owned());
    assert_eq!(
        pairs(&install_specs_for(&active, "claude")),
        vec![
            pair("alpha", "skills/alpha"),
            pair("both", "skills/both"),
            pair("codemap", "skills/codemap"),
            pair("dual-track", "plugins/dual-track"),
            pair("plug", "skills/plug"),
        ],
        "claude == skills-dir 만, 이름 바이트 순"
    );
    assert_eq!(
        pairs(&install_specs_for(&active, "codex")),
        vec![pair("beta", "skills/beta"), pair("both", "skills/both"), pair("cplug", "skills/cplug")],
        "codex == skills-dir 만(plugin·키 없음·다른 호스트는 제외), claude 쪽과 섞이지 않는다"
    );
    assert_eq!(install_specs(&active), install_specs_for(&active, "claude"), "기존 함수는 claude 와 같다");
    for h in ["", "Codex", "CLAUDE", "gemini", " codex", "codex "] {
        assert!(install_specs_for(&active, h).is_empty(), "모르는 호스트 `{h}` 는 빈 목록");
    }
}

// ---------------------------------------------------------------- B · C. Codex 설치·갱신·보관 실행

#[test]
fn codex_run_installs_exact_comparison_trees_archives_and_leaves_claude_alone() {
    let ax = cx("cx-run");
    let cm = ax.repo.join("skills/codemap");
    let dt = ax.repo.join("plugins/dual-track");
    write_text(&cm.join("scripts/tests/keep.mjs"), "깊이 2 의 tests 는 포함\n");
    write_text(&cm.join("scripts/__pycache__/m.pyc"), "제외\n");
    write_text(&cm.join(".in_use"), "제외\n");
    write_text(&cm.join("Thumbs.db"), "제외\n");
    write_text(&dt.join("lib/.DS_Store"), "제외\n");
    fill_codex(&ax);
    let cs = cskills(&ax);
    let (home_before, claude_before, repo_before) = (tree(&ax.home, false), tree(&ax.claude(), false), tree(&ax.repo, false));
    let heretic_before = tree(&cs.join("heretic"), false);
    let synced_before = tree(&cs.join("synced"), false);

    let plan = plan_ok(&ax);
    assert_eq!(
        plan.actions,
        strs(&["update-skill codemap", "install-skill dual-track", "archive-skill heretic", "archive-skill synced"]),
        "낮은 버전은 갱신, 없으면 설치, 정본 밖 폴더는 보관(숨김 폴더·파일은 대상 아님)"
    );
    assert_eq!(plan.skills_dir, cs);
    assert_eq!(plan.archive_dir, carchive(&ax));
    assert_eq!(tree(&ax.home, false), home_before, "계획은 디스크를 읽기만 한다");

    // 갱신 도중(after-update)의 임시 폴더는 `.codex` 바로 아래에 있고 `.claude` 아래에는 없다.
    let seen: RefCell<Option<(Vec<String>, Vec<String>)>> = RefCell::new(None);
    let fp = |p: &str, _path: &Path| -> io::Result<()> {
        if p == "after-update" {
            *seen.borrow_mut() = Some((tmp_names(&codex_dir(&ax)), tmp_names(&ax.claude())));
        }
        Ok(())
    };
    let run = run_plan(&plan, Some(&fp)).unwrap();
    let (in_codex, in_claude) = seen.into_inner().expect("after-update 가 불리지 않았다");
    assert_eq!(in_codex.len(), 1, "임시 폴더는 .codex 아래 하나: {in_codex:?}");
    assert!(in_claude.is_empty(), "임시 폴더가 .claude 아래에 생겼다: {in_claude:?}");
    commit(run);

    assert_eq!(tree(&cs.join("codemap"), false), want_codemap(&[("scripts/tests/keep.mjs", "깊이 2 의 tests 는 포함\n")]),"비교 트리만 정확히(제외 이름·tests/reviews 깊이 1 제외, 옛 파일 없음)");
    assert_eq!(tree(&cs.join("dual-track"), false), want_dual_track(), "새로 설치한 폴더도 비교 트리와 같다");
    assert_eq!(tree(&carchive(&ax).join("heretic"), false), heretic_before);
    assert_eq!(tree(&carchive(&ax).join("synced"), false), synced_before);
    assert_eq!(names(&cs), strs(&[".trash", "README.md", "codemap", "dual-track"]), "보관한 폴더는 사라지고 숨김 폴더·파일은 그대로");
    assert_eq!(names(&carchive(&ax)), strs(&["heretic", "synced"]));
    assert_eq!(std::fs::read(cs.join("README.md")).unwrap(), "폴더가 아닌 파일\n".as_bytes());
    assert_eq!(std::fs::read(cs.join(".trash/t.txt")).unwrap(), "숨김 폴더\n".as_bytes());
    assert_eq!(names(&codex_dir(&ax)), strs(&["AGENTS.md", "config.toml", "skills", "skills-archive"]), "임시 폴더 없음, 설정 파일은 그대로");
    assert_eq!(std::fs::read(codex_dir(&ax).join("config.toml")).unwrap(), "model = \"x\"\n".as_bytes());
    assert_eq!(tree(&ax.claude(), false), claude_before, "~/.claude 는 읽지도 쓰지도 않는다");
    assert_eq!(tree(&ax.repo, false), repo_before, "소스는 그대로");
    assert_no_tmp_leftovers(&ax.home);

    // 같은 내용이면 동작이 없다(멱등).
    let again = plan_ok(&ax);
    assert!(again.actions.is_empty() && again.steps.is_empty(), "{:?}", again.actions);
    let t = tree(&ax.home, false);
    commit(run_plan(&again, None).unwrap());
    assert_eq!(tree(&ax.home, false), t);
}

#[test]
fn codex_local_modification_blocks_everything_with_diff_lines() {
    let ax = cx("cx-mod");
    let cs = cskills(&ax);
    put_repo_dual_track(&cs.join("dual-track"));
    write_text(&cs.join("dual-track/lib/a.mjs"), "export const a = 2;\n");
    write_text(&cs.join("dual-track/lib/mine.mjs"), "내가 만든 파일\n");
    skill_at(&cs.join("heretic"), "heretic", "목록 밖", None); // 막히지 않았다면 보관됐을 폴더
    let before = tree(&ax.home, false); // codemap 은 없으므로 막히지 않았다면 설치됐을 것이다
    let err = plan(&ax).unwrap_err();
    assert_eq!(err.code, "local-modification", "{err}");
    assert_eq!(err.diff, strs(&["diff dual-track ~ lib/a.mjs", "diff dual-track - lib/mine.mjs"]));
    assert!(err.message.contains("dual-track"), "{}", err.message);
    assert_eq!(tree(&ax.home, false), before, "전부 아니면 전무: 다른 스킬 설치·보관도 하지 않는다");
    // 사용자가 직접 고친 부분을 되돌리면 dual-track 은 동작 없음이고 나머지가 계획된다.
    std::fs::remove_file(cs.join("dual-track/lib/mine.mjs")).unwrap();
    write_text(&cs.join("dual-track/lib/a.mjs"), "export const a = 1;\n");
    assert_eq!(plan_ok(&ax).actions, strs(&["install-skill codemap", "archive-skill heretic"]));
}

#[test]
fn codex_archive_names_conflicts_links_and_hidden_entries() {
    let ax = cx("cx-arch");
    let (cs, ar) = (cskills(&ax), carchive(&ax));
    put_repo_codemap(&cs.join("codemap"));
    put_repo_dual_track(&cs.join("dual-track"));
    write_text(&cs.join("heretic/h.txt"), "heretic 본문\n");
    write_text(&cs.join("synced/abc/s.txt"), "묶음\n");
    write_text(&cs.join(".hidden/h.txt"), "숨김\n");
    write_text(&cs.join("README.md"), "파일\n");
    write_text(&ar.join("heretic/x.txt"), "먼저 있던\n");
    write_text(&ar.join("heretic.2/y.txt"), "두 번째\n");
    let ext = ax.root.join("external target");
    write_text(&ext.join("keep.txt"), "남의 파일\n");
    write_text(&ext.join("sub/deep.txt"), "깊은 파일\n");
    link_dir(&cs.join("linked"), &ext);
    // Claude 쪽 보관 폴더의 같은 이름은 Codex 의 충돌로 세지 않는다.
    write_text(&ax.claude().join("skills-archive/synced/mine.txt"), "Claude 보관 미끼\n");
    let (claude_before, ext_before) = (tree(&ax.claude(), false), tree(&ext, false));
    let plan = plan_ok(&ax);
    assert_eq!(
        plan.actions,
        strs(&["archive-skill heretic as heretic.3", "archive-skill linked", "archive-skill synced"]),
        "충돌은 가장 작은 빈 번호, 링크 폴더도 보관 대상, .claude 보관 폴더는 보지 않는다"
    );
    commit(run_plan(&plan, None).unwrap());
    let mut want_archive = want(&[
        ("heretic/x.txt", "먼저 있던\n"),
        ("heretic.2/y.txt", "두 번째\n"),
        ("heretic.3/h.txt", "heretic 본문\n"),
        ("synced/abc/s.txt", "묶음\n"),
    ]);
    want_archive.insert("linked@".to_owned(), vec![]);
    assert_eq!(tree(&ar, false), want_archive, "링크는 링크째 옮기고 안으로 내려가지 않는다");
    assert_eq!(names(&cs), strs(&[".hidden", "README.md", "codemap", "dual-track"]));
    assert_eq!(tree(&ext, false), ext_before, "링크 대상은 건드리지 않는다");
    assert_eq!(tree(&ax.claude(), false), claude_before);
    assert_no_tmp_leftovers(&ax.home);
}

/// 계획이 `code` 로 실패하고 디스크(저장소 포함)를 건드리지 않았는지 확인하고 오류를 돌려준다.
fn expect_plan_error(ax: &Ax, specs: &[SkillSpec], code: &str) -> SkillPlanError {
    let before = tree(&ax.root, false);
    let e = plan_skills_in(&ax.repo, &ax.home, ".codex", specs, &enabled(ax)).expect_err(code);
    assert_eq!(e.code, code, "{e}");
    assert!(e.diff.is_empty(), "{code}: diff 는 local-modification 에서만 채운다");
    assert_eq!(tree(&ax.root, false), before, "{code}: 쓰기 전 검사");
    e
}

#[test]
fn codex_plan_errors_table_writes_nothing() {
    let ax = cx("cx-err1");
    expect_plan_error(&ax, &[sp("codemap", "../escape")], "source-invalid");
    let ax = cx("cx-err2");
    expect_plan_error(&ax, &[sp("codemap", "skills/nope")], "source-missing");
    // 목적지가 링크면(Codex 경로에서도) 내용과 상관없이 dest-is-link. 링크 대상은 건드리지 않는다.
    let ax = cx("cx-err3");
    let ext = ax.root.join("link target");
    write_text(&ext.join("SKILL.md"), "다른 내용\n");
    link_dir(&cskills(&ax).join("dual-track"), &ext);
    let ext_before = tree(&ext, false);
    let e = expect_plan_error(&ax, &specs(&ax), "dest-is-link");
    assert!(e.message.contains("dual-track"), "{}", e.message);
    assert_eq!(tree(&ext, false), ext_before);
    // 보관 이름이 255바이트를 넘으면 쓰기 전에 거절한다(`.2` 를 붙이면 256).
    let ax = cx("cx-err4");
    let long = "a".repeat(254);
    write_text(&cskills(&ax).join(&long).join("x.txt"), "x");
    std::fs::create_dir_all(carchive(&ax).join(&long)).unwrap();
    let e = expect_plan_error(&ax, &[], "archive-name-too-long");
    assert!(e.message.contains(&long[..10]), "메시지에 폴더 이름: {}", e.message);
}

// ---------------------------------------------------------------- G. 대소문자·읽기 전용

#[test]
fn codex_dest_lookup_ignores_case_and_keeps_existing_name() {
    let ax = cx("cx-case");
    let cs = cskills(&ax);
    put_repo_codemap(&cs.join("codemap"));
    put_repo_dual_track(&cs.join("Dual-Track"));
    assert!(plan_ok(&ax).actions.is_empty(), "대소문자만 다른 폴더도 정본 안: 설치도 보관도 아님");
    write_text(&cs.join("Dual-Track/.claude-plugin/plugin.json"), "{ \"version\": \"1.0.0\" }");
    write_text(&cs.join("Dual-Track/SKILL.md"), "옛 내용");
    let plan = plan_ok(&ax);
    assert_eq!(plan.actions, strs(&["update-skill dual-track"]));
    commit(run_plan(&plan, None).unwrap());
    assert_eq!(names(&cs), strs(&["Dual-Track", "codemap"]), "기존 폴더 이름을 그대로 쓴다(같은 이름의 폴더를 더 만들지 않는다)");
    assert_eq!(tree(&cs.join("Dual-Track"), false), want_dual_track());
    assert_no_tmp_leftovers(&ax.home);
}

#[test]
fn codex_update_replaces_readonly_files_completely() {
    let ax = cx("cx-ro");
    let cm = cskills(&ax).join("codemap");
    put_old_codemap(&cm);
    write_text(&cm.join("deep/dir/ro.txt"), "readonly");
    write_text(&cm.join("node_modules/pkg/i.js"), "x");
    set_readonly(&cm.join("scripts/old.mjs"), true);
    set_readonly(&cm.join("deep/dir/ro.txt"), true);
    assert_eq!(readonly_files(&ax.home).len(), 2, "시험 준비: 읽기 전용 옛 파일 둘");
    let plan = plan_ok(&ax);
    assert_eq!(plan.actions, strs(&["update-skill codemap", "install-skill dual-track"]));
    commit(run_plan(&plan, None).unwrap());
    assert_eq!(tree(&cm, false), want_codemap(&[]), "목적지 폴더를 통째로 교체: 옛 파일(제외 이름 포함)은 남지 않는다");
    assert!(readonly_files(&ax.home).is_empty(), "읽기 전용이던 옛 파일이 남지 않았다");
    assert_eq!(names(&cskills(&ax)), strs(&["codemap", "dual-track"]));
    assert_eq!(names(&codex_dir(&ax)), strs(&["skills"]), "임시 폴더는 없다");
}

// ---------------------------------------------------------------- D. 되돌림

#[test]
fn codex_failure_at_every_point_rolls_back_to_identical_tree() {
    // 깨끗한 실행의 failpoint 호출 순서와 경로를 고정한다.
    let log: RefCell<Vec<(String, PathBuf)>> = RefCell::new(vec![]);
    let ax = full_fixture("cx-fp0");
    let plan = plan_ok(&ax);
    {
        let fp = |p: &str, path: &Path| -> io::Result<()> {
            log.borrow_mut().push((p.to_owned(), path.to_path_buf()));
            Ok(())
        };
        commit(run_plan(&plan, Some(&fp)).unwrap());
    }
    let log = log.into_inner();
    let seq: Vec<&str> = log.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(
        seq,
        [
            "before-update", "after-update", "before-install", "after-install", "before-archive", "after-archive",
            "before-archive", "after-archive"
        ]
    );
    let (cs, ar) = (cskills(&ax), carchive(&ax));
    assert_eq!(log[0].1, cs.join("codemap"));
    assert_eq!(log[1].1, cs.join("codemap"));
    assert_eq!(log[2].1, cs.join("dual-track"));
    assert_eq!(log[3].1, cs.join("dual-track"));
    assert_eq!(log[4].1, cs.join("heretic"));
    assert_eq!(log[5].1, ar.join("heretic"));
    assert_eq!(log[6].1, cs.join("synced"));
    assert_eq!(log[7].1, ar.join("synced"));
    // 어느 호출에서 실패해도(Err) 홈 전체(.claude 포함)는 시작 때와 바이트·권한 단위로 같다.
    for k in 0..log.len() {
        let ax = full_fixture(&format!("cx-fp1-{k}"));
        let (before, md) = (tree(&ax.home, false), modes(&ax.home));
        let plan = plan_ok(&ax);
        let n = Cell::new(0usize);
        let fp = |_p: &str, _path: &Path| -> io::Result<()> {
            let i = n.get();
            n.set(i + 1);
            if i == k {
                Err(io::Error::other("주입된 실패"))
            } else {
                Ok(())
            }
        };
        let err = run_plan(&plan, Some(&fp)).unwrap_err();
        assert_eq!(err.code, "apply-failed", "k={k}: {err}");
        assert_eq!(tree(&ax.home, false), before, "k={k}: 되돌리지 못한 것이 있다");
        assert_eq!(modes(&ax.home), md, "k={k}: 권한이 바뀌었다");
        assert_no_tmp_leftovers(&ax.home);
        assert_eq!(plan_ok(&ax).actions, plan.actions, "k={k}: 실패 뒤 다시 계획해도 같다");
    }
    // `.codex` 자체가 없는 홈: 둘째 설치가 실패하면 만들었던 폴더까지 모두 사라진다.
    for k in 0..4 {
        let ax = cx(&format!("cx-fp2-{k}"));
        let before = tree(&ax.home, false);
        let plan = plan_ok(&ax);
        assert_eq!(plan.actions, strs(&["install-skill codemap", "install-skill dual-track"]));
        let n = Cell::new(0usize);
        let fp = |_p: &str, _path: &Path| -> io::Result<()> {
            let i = n.get();
            n.set(i + 1);
            if i == k {
                Err(io::Error::other("주입된 실패"))
            } else {
                Ok(())
            }
        };
        let err = run_plan(&plan, Some(&fp)).unwrap_err();
        assert_eq!(err.code, "apply-failed", "bare k={k}: {err}");
        assert_eq!(tree(&ax.home, false), before, "bare k={k}");
        assert!(!codex_dir(&ax).exists(), "bare k={k}: 만든 .codex 폴더가 남았다");
    }
}

#[test]
fn codex_rollback_after_success_restores_start_exactly() {
    let ax = full_fixture("cx-rb");
    let (before, md) = (tree(&ax.home, false), modes(&ax.home));
    let run = run_plan(&plan_ok(&ax), None).unwrap();
    let mut after = tree(&ax.home, false);
    assert_ne!(after, before, "실행은 홈을 바꾼다");
    // 실행 중(커밋 전)에는 실행이 쥔 임시 폴더가 보인다. 커밋 뒤 트리와 비교하려고 뺀다.
    after.retain(|k, _| !k.starts_with(".codex/.dotskills-tmp-"));
    rollback(run).unwrap();
    assert_eq!(tree(&ax.home, false), before, "성공한 실행도 rollback 으로 통째로 되돌린다(.claude 포함)");
    assert_eq!(modes(&ax.home), md);
    assert_no_tmp_leftovers(&ax.home);
    assert!(!codex_dir(&ax).join("skills-archive").exists(), "만들었던 보관 폴더도 없다");
    // 되돌린 뒤 다시 실행하면 처음과 같은 결과.
    commit(run_plan(&plan_ok(&ax), None).unwrap());
    assert_eq!(tree(&ax.home, false), after);
}

// ---------------------------------------------------------------- F. host_dir 검사

#[test]
fn host_dir_invalid_inputs_are_rejected_table() {
    let ax = cx("cx-hd");
    fill_codex(&ax);
    let abs = fwd(&codex_dir(&ax));
    let before = tree(&ax.root, false);
    let (sp_, en) = (specs(&ax), enabled(&ax));
    let bad = [
        "", ".", "..", abs.as_str(), ".claude/skills", ".codex/", ".CODEX", ".Claude", "codex", ".codex ",
    ];
    for h in bad {
        let e = plan_skills_in(&ax.repo, &ax.home, h, &sp_, &en).expect_err(h);
        assert_eq!(e.code, "host-dir-invalid", "host_dir={h:?}: {e}");
        assert!(e.diff.is_empty());
        assert!(plan_skills_in(&ax.repo, &ax.home, h, &[], &BTreeSet::new()).is_err(), "빈 입력이어도 거절: {h:?}");
    }
    assert_eq!(tree(&ax.root, false), before, "거절은 쓰기 0");
    // 정확히 둘은 받는다.
    for ok in [".claude", ".codex"] {
        let p = plan_skills_in(&ax.repo, &ax.home, ok, &sp_, &en).unwrap_or_else(|e| panic!("{ok}: {e}"));
        assert_eq!(p.skills_dir, ax.home.join(ok).join("skills"));
        assert_eq!(p.archive_dir, ax.home.join(ok).join("skills-archive"));
    }
}

// ---------------------------------------------------------------- E. 대조군: Claude 쪽은 그대로

#[test]
fn plan_skills_equals_plan_skills_in_claude() {
    let ax = Ax::new("cx-eq");
    let active = ax.active();
    let (specs, enabled) = (install_specs(&active), enabled_lowercase(&active));
    let a = plan_skills(&ax.repo, &ax.home, &specs, &enabled);
    let b = plan_skills_in(&ax.repo, &ax.home, ".claude", &specs, &enabled);
    assert_eq!(a, b, "모든 필드가 같은 계획");
    let p = b.unwrap();
    assert_eq!(p.actions, strs(&["update-skill codemap", "archive-skill heretic", "archive-skill synced", "archive-skill youtube-research"]));
    assert_eq!(p.skills_dir, ax.skills());
    assert_eq!(p.archive_dir, ax.archive());
    // 오류도 같다(로컬 수정 정지 + diff 줄).
    write_text(&ax.skills().join("dual-track/lib/a.mjs"), "export const a = 9;\n");
    let a = plan_skills(&ax.repo, &ax.home, &specs, &enabled);
    let b = plan_skills_in(&ax.repo, &ax.home, ".claude", &specs, &enabled);
    assert_eq!(a.as_ref().unwrap_err().code, "local-modification");
    assert_eq!(a, b);
}

#[test]
fn claude_flow_is_unchanged_and_temp_stays_under_claude() {
    let ax = Ax::new("cx-claude");
    let active = ax.active();
    let plan = plan_skills(&ax.repo, &ax.home, &install_specs(&active), &enabled_lowercase(&active)).unwrap();
    assert_eq!(plan.skills_dir, ax.skills());
    let seen: RefCell<Option<(Vec<String>, Vec<String>)>> = RefCell::new(None);
    let fp = |p: &str, _path: &Path| -> io::Result<()> {
        if p == "after-update" {
            *seen.borrow_mut() = Some((tmp_names(&ax.claude()), tmp_names(&codex_dir(&ax))));
        }
        Ok(())
    };
    commit(run_plan(&plan, Some(&fp)).unwrap());
    let (in_claude, in_codex) = seen.into_inner().expect("after-update 가 불리지 않았다");
    assert_eq!(in_claude.len(), 1, "Claude 임시 폴더는 여전히 .claude 아래: {in_claude:?}");
    assert!(in_claude[0].starts_with(".dotskills-tmp-"));
    assert!(in_codex.is_empty());
    assert!(!codex_dir(&ax).exists(), "Claude 실행이 .codex 를 만들지 않는다");
    assert_eq!(
        names(&ax.skills()),
        strs(&[".trash", "README.md", "codemap", "dual-track"]),
        "보관한 폴더는 사라지고 숨김 폴더·파일은 그대로"
    );
    assert_no_tmp_leftovers(&ax.home);
}

// ---------------------------------------------------------------- H. 환경 변수

/// 같은 Codex 시나리오를 한 번 실행하고 (`.codex` 최종 트리, 갱신 중 `.codex` 임시 폴더 이름, 감시 폴더 안 항목)을 돌려준다.
fn run_codex_scenario(ax: &Ax, watch: &Path) -> (Tree, Vec<String>, Vec<String>) {
    fill_codex(ax);
    let plan = plan_ok(ax);
    let seen: RefCell<(Vec<String>, Vec<String>)> = RefCell::new((vec![], vec![]));
    let fp = |p: &str, _path: &Path| -> io::Result<()> {
        if p == "after-update" {
            *seen.borrow_mut() = (tmp_names(&codex_dir(ax)), names(watch));
        }
        Ok(())
    };
    commit(run_plan(&plan, Some(&fp)).unwrap());
    let (tmp, watched) = seen.into_inner();
    (tree(&codex_dir(ax), false), tmp, watched)
}

#[test]
fn environment_variables_do_not_change_the_codex_result() {
    if !crate::common::alone_in_process(&crate::common::test_path(module_path!(), "environment_variables_do_not_change_the_codex_result")) {
        return;
    }
    let reference = cx("cx-env-ref");
    let ref_decoy = reference.root.join("env-decoy");
    std::fs::create_dir_all(&ref_decoy).unwrap();
    let want_run = run_codex_scenario(&reference, &ref_decoy);
    assert_eq!(want_run.1.len(), 1, "임시 폴더는 .codex 아래: {:?}", want_run.1);

    let ax = cx("cx-env");
    let decoy = ax.root.join("env-decoy");
    std::fs::create_dir_all(&decoy).unwrap();
    let vars = ["TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE"];
    let saved: Vec<(&str, Option<std::ffi::OsString>)> = vars.iter().map(|v| (*v, std::env::var_os(v))).collect();
    for v in vars {
        std::env::set_var(v, &decoy);
    }
    let got = run_codex_scenario(&ax, &decoy);
    for (v, old) in saved {
        match old {
            Some(o) => std::env::set_var(v, o),
            None => std::env::remove_var(v),
        }
    }
    assert_eq!(got.0, want_run.0, "환경 변수를 바꿔도 결과 트리가 같다");
    assert_eq!(got.1.len(), 1, "임시 폴더는 환경 변수가 가리키는 곳이 아니라 .codex 아래: {:?}", got.1);
    assert!(got.1[0].starts_with(".dotskills-tmp-"));
    assert!(got.2.is_empty(), "환경 변수가 가리키는 폴더에 아무것도 만들지 않는다: {:?}", got.2);
    assert!(names(&decoy).is_empty(), "실행 뒤에도 그 폴더는 비어 있다");
}
