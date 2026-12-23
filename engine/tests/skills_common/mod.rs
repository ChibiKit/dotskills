// ds11a2 계약 시험 공용 도구(가짜 홈·저장소 조립, 트리 비교, 링크 만들기). 계약의 일부라서 구현 과제가 고칠 수 없다.
// 시험 파일은 `mod common; mod skills_common;` 로 쓴다. 실제 HOME·저장소는 읽지도 쓰지도 않고
// 임시 폴더는 `target/tmp` 아래(E:)만 쓴다. 이 도구는 환경 변수를 읽지 않는다.
#![allow(dead_code)]

use crate::common::{now, sandbox};
use dotskills::active::{load, Active};
use dotskills::host::claude_apply::skills::{
    enabled_lowercase, install_specs, plan_skills, SkillPlan, SkillPlanError, SkillSpec,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub const V_CM_REPO: &str = "2.0.0"; // 저장소 skills/codemap
pub const V_DT_REPO: &str = "1.3.3"; // 저장소 plugins/dual-track

/// 파일은 바이트, 폴더는 키 끝 `/`(값 비어 있음), 링크(심볼릭·정션)는 키 끝 `@`(값 비어 있음 — 따라가지 않는다).
pub type Tree = BTreeMap<String, Vec<u8>>;

pub fn write_text(p: &Path, s: &str) {
    write_bytes(p, s.as_bytes());
}

pub fn write_bytes(p: &Path, b: &[u8]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, b).unwrap();
}

/// `<dir>/SKILL.md` + (선택) `.claude-plugin/plugin.json` 의 version.
pub fn skill_at(dir: &Path, name: &str, desc: &str, version: Option<&str>) {
    write_text(
        &dir.join("SKILL.md"),
        &format!("---\nname: {name}\ndescription: {desc}\n---\n본문 {name}\n"),
    );
    if let Some(v) = version {
        write_text(
            &dir.join(".claude-plugin/plugin.json"),
            &format!("{{ \"name\": \"{name}\", \"version\": \"{v}\" }}"),
        );
    }
}

pub fn set_readonly(p: &Path, on: bool) {
    let mut perm = std::fs::metadata(p).unwrap().permissions();
    perm.set_readonly(on);
    std::fs::set_permissions(p, perm).unwrap();
}

/// 홈 트리(링크는 따라가지 않는다). 읽을 수 없는 폴더는 건너뛴다.
pub fn tree(root: &Path) -> Tree {
    fn walk(base: &Path, d: &Path, out: &mut Tree) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let rel = e
                .path()
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            let ft = md.file_type();
            if ft.is_symlink() {
                out.insert(format!("{rel}@"), vec![]);
            } else if ft.is_dir() {
                out.insert(format!("{rel}/"), vec![]);
                walk(base, &e.path(), out);
            } else {
                out.insert(rel, std::fs::read(e.path()).unwrap());
            }
        }
    }
    let mut out = Tree::new();
    walk(root, root, &mut out);
    out
}

/// 읽기 전용 속성이 켜진 일반 파일의 상대 경로 집합(링크는 따라가지 않는다).
pub fn readonly_set(root: &Path) -> BTreeSet<String> {
    fn walk(base: &Path, d: &Path, out: &mut BTreeSet<String>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            let ft = md.file_type();
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                walk(base, &e.path(), out);
            } else if md.permissions().readonly() {
                out.insert(
                    e.path()
                        .strip_prefix(base)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/"),
                );
            }
        }
    }
    let mut out = BTreeSet::new();
    walk(root, root, &mut out);
    out
}

/// 트리에서 `prefix`(예: `.claude/skills/heretic`) 자신과 그 아래를 `new_prefix` 로 옮긴 사본.
pub fn moved(t: &Tree, prefix: &str, new_prefix: &str) -> Tree {
    let mut out = Tree::new();
    for (k, v) in t {
        let k = k.as_str();
        let hit = k == prefix
            || k == format!("{prefix}/")
            || k == format!("{prefix}@")
            || k.starts_with(&format!("{prefix}/"));
        if hit {
            out.insert(format!("{new_prefix}{}", &k[prefix.len()..]), v.clone());
        } else {
            out.insert(k.to_owned(), v.clone());
        }
    }
    add_parents(&mut out);
    out
}

/// 트리의 모든 키에 대해 부모 폴더 키(`a/b/`)가 없으면 더한다.
pub fn add_parents(out: &mut Tree) {
    let mut parents = vec![];
    for k in out.keys() {
        let mut acc = String::new();
        let parts: Vec<&str> = k.trim_end_matches(['/', '@']).split('/').collect();
        for p in &parts[..parts.len().saturating_sub(1)] {
            acc.push_str(p);
            acc.push('/');
            parents.push(acc.clone());
        }
    }
    for p in parents {
        out.entry(p).or_default();
    }
}

/// `base`(예: `.claude/skills/codemap`) 아래에 `files`(상대 경로, 바이트)를 더한 사본. 부모 폴더 키도 채운다.
pub fn with_files<S: AsRef<str>>(t: &Tree, base: &str, files: &[(S, Vec<u8>)]) -> Tree {
    let mut out = t.clone();
    out.insert(format!("{base}/"), vec![]);
    for (rel, bytes) in files {
        out.insert(format!("{base}/{}", rel.as_ref()), bytes.clone());
    }
    add_parents(&mut out);
    out
}

/// 저장소 트리에서 소스 스킬의 비교 트리에 들어가는 파일(제외 이름은 시험이 직접 안다)을 `(상대 경로, 바이트)` 로 뽑는다.
/// 오라클을 구현 함수에 의존하지 않으려고 `Fx` 의 고정된 소스 구성(codemap · dual-track)만 안다.
pub fn fixture_source_files(repo_tree: &Tree, name: &str) -> Vec<(String, Vec<u8>)> {
    let rels: &[&str] = match name {
        "codemap" => &["SKILL.md", ".claude-plugin/plugin.json", "scripts/map.mjs"],
        "dual-track" => &["SKILL.md", ".claude-plugin/plugin.json", "lib/a.mjs"],
        other => panic!("unknown fixture skill {other}"),
    };
    let src = if name == "codemap" { "skills/codemap" } else { "plugins/dual-track" };
    rels.iter()
        .map(|r| {
            let key = format!("{src}/{r}");
            let bytes = repo_tree
                .get(&key)
                .unwrap_or_else(|| panic!("missing {key}"))
                .clone();
            ((*r).to_owned(), bytes)
        })
        .collect()
}

/// 트리에서 `prefix` 자신과 그 아래를 지운 사본.
pub fn without(t: &Tree, prefix: &str) -> Tree {
    t.iter()
        .filter(|(k, _)| {
            let k = k.as_str();
            !(k == prefix
                || k == format!("{prefix}/")
                || k == format!("{prefix}@")
                || k.starts_with(&format!("{prefix}/")))
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// 디렉터리 링크(Windows 는 정션 `mklink /J`, 관리자 권한 불필요 / 그 밖은 심볼릭 링크). 만들 수 없으면 시험을 실패시킨다(건너뛰지 않는다).
#[cfg(windows)]
pub fn mk_dir_link(link: &Path, target: &Path) {
    use std::os::windows::process::CommandExt;
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    let o = std::process::Command::new("cmd")
        .args(["/D", "/S"])
        .raw_arg("/C")
        .raw_arg(format!(
            "\"mklink /J \"{}\" \"{}\"\"",
            link.display().to_string().replace('/', "\\"),
            target.display().to_string().replace('/', "\\")
        ))
        .output()
        .expect("run cmd");
    assert!(
        o.status.success(),
        "mklink /J failed: {} {}",
        String::from_utf8_lossy(&o.stdout),
        String::from_utf8_lossy(&o.stderr)
    );
}

#[cfg(not(windows))]
pub fn mk_dir_link(link: &Path, target: &Path) {
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(target, link).unwrap();
}

/// 링크 자체를 지운다(대상은 건드리지 않는다).
#[cfg(windows)]
pub fn rm_dir_link(link: &Path) {
    std::fs::remove_dir(link).unwrap();
}

#[cfg(not(windows))]
pub fn rm_dir_link(link: &Path) {
    std::fs::remove_file(link).unwrap();
}

pub fn active_json() -> Value {
    json!({
        "core": ["codemap", "dual-track", "superpowers"],
        "official": ["github"],
        "base_hooks": ["dotskills-wip", "github-rate"],
        "host_builtin": [],
        "projects": {},
        "skills": {
            "codemap": {
                "source": "skills/codemap",
                "hosts": { "claude": "skills-dir" },
                "required": true,
                "triggers": []
            },
            "dual-track": {
                "source": "plugins/dual-track",
                "hosts": { "claude": "skills-dir" },
                "required": true,
                "triggers": []
            },
            "superpowers": {
                "source": "marketplace:superpowers@claude-plugins-official",
                "hosts": { "claude": "plugin" },
                "required": true,
                "triggers": []
            }
        }
    })
}

/// 가짜 저장소 + 가짜 홈. `Ax::new`(ds11a3 공용 도구)와 같은 모양이다.
pub struct Fx {
    pub root: PathBuf,
    pub repo: PathBuf,
    pub home: PathBuf,
}

impl Fx {
    /// 홈 폴더 이름은 공백이 든 `home dir`.
    pub fn new(tag: &str) -> Fx {
        Fx::with_home(tag, "home dir")
    }

    /// 정본과 어긋난 가짜 홈: 낡은 codemap(1.9.0, 읽기 전용 옛 파일 포함) · 일치하는 dual-track · 목록 밖 스킬 3
    /// (heretic · youtube-research · synced) · 숨김 폴더 `.trash` · 폴더가 아닌 파일 `README.md` · 설정과 훅 파일.
    pub fn with_home(tag: &str, home_name: &str) -> Fx {
        let root = sandbox(&format!("ds11a2-{tag}"));
        let fx = Fx {
            repo: root.join("repo"),
            home: root.join(home_name),
            root,
        };
        std::fs::create_dir_all(&fx.home).unwrap();
        write_text(
            &fx.repo.join("active.json"),
            &serde_json::to_string_pretty(&active_json()).unwrap(),
        );
        // 저장소 소스: 제외 대상(tests·reviews·.git·node_modules)이 함께 들어 있다.
        let cm = fx.repo.join("skills/codemap");
        skill_at(&cm, "codemap", "코드 지도 codemap", Some(V_CM_REPO));
        write_text(&cm.join("scripts/map.mjs"), "export const map = 1;\n");
        write_text(&cm.join("tests/t.mjs"), "// 제외\n");
        write_text(&cm.join("reviews/r.md"), "제외\n");
        write_text(&cm.join("node_modules/x.js"), "제외\n");
        write_text(&cm.join(".git/HEAD"), "ref: x\n");
        let dt = fx.repo.join("plugins/dual-track");
        skill_at(&dt, "dual-track", "dual-track 과제", Some(V_DT_REPO));
        write_text(&dt.join("lib/a.mjs"), "export const a = 1;\n");
        // 홈
        let cs = fx.skills();
        let old = cs.join("codemap");
        skill_at(&old, "codemap", "옛 codemap", Some("1.9.0"));
        write_text(&old.join("scripts/old.mjs"), "옛 파일\n");
        set_readonly(&old.join("scripts/old.mjs"), true);
        let dtd = cs.join("dual-track");
        skill_at(&dtd, "dual-track", "dual-track 과제", Some(V_DT_REPO));
        write_text(&dtd.join("lib/a.mjs"), "export const a = 1;\n");
        skill_at(&cs.join("heretic"), "heretic", "목록 밖", None);
        write_text(&cs.join("heretic/data/x.txt"), "데이터\n");
        skill_at(&cs.join("youtube-research"), "youtube-research", "목록 밖", None);
        skill_at(&cs.join("synced/abc"), "abc", "스킬이 아닌 묶음 폴더 안", None);
        write_text(&cs.join(".trash/t.txt"), "숨김 폴더\n");
        write_text(&cs.join("README.md"), "폴더가 아닌 파일\n");
        write_text(&fx.claude().join("settings.json"), "{\"theme\": \"dark\"}\n");
        write_text(&fx.claude().join("hooks/dotskills-wip-hook.js"), "// hook\n");
        fx
    }

    /// 홈도 스킬 폴더도 없는 저장소만(소스는 `with_home` 과 같다). 홈 폴더 자체는 비어 있다.
    pub fn bare(tag: &str) -> Fx {
        let fx = Fx::with_home(tag, "home dir");
        set_readonly(&fx.skills().join("codemap/scripts/old.mjs"), false);
        std::fs::remove_dir_all(fx.claude()).unwrap();
        fx
    }

    pub fn claude(&self) -> PathBuf {
        self.home.join(".claude")
    }
    pub fn skills(&self) -> PathBuf {
        self.claude().join("skills")
    }
    pub fn archive(&self) -> PathBuf {
        self.claude().join("skills-archive")
    }
    pub fn active(&self) -> Active {
        load(&self.repo, None, now()).expect("fixture active.json loads")
    }
    pub fn specs(&self) -> Vec<SkillSpec> {
        install_specs(&self.active())
    }
    pub fn enabled(&self) -> BTreeSet<String> {
        enabled_lowercase(&self.active())
    }
    pub fn plan(&self) -> Result<SkillPlan, SkillPlanError> {
        plan_skills(&self.repo, &self.home, &self.specs(), &self.enabled())
    }
    pub fn plan_ok(&self) -> SkillPlan {
        self.plan().unwrap_or_else(|e| panic!("plan failed: {e} {:?}", e.diff))
    }
    /// 홈 전체 트리.
    pub fn home_tree(&self) -> Tree {
        tree(&self.home)
    }
    /// 저장소 전체 트리(소스가 바뀌지 않았는지 볼 때).
    pub fn repo_tree(&self) -> Tree {
        tree(&self.repo)
    }
}

/// 홈 아래 어디에도 `.dotskills-tmp` 로 시작하는 임시 항목이 남지 않았는지.
pub fn assert_no_tmp_leftovers(home: &Path) {
    for k in tree(home).keys() {
        assert!(
            !k.split('/').any(|seg| seg.starts_with(".dotskills-tmp")),
            "임시 항목이 남았다: {k}"
        );
    }
}
