// ds12b2 계약 시험 공용 도구(가짜 Codex 홈·저장소·active.json 조립). 계약의 일부라서 구현 과제가 고칠 수 없다.
// 시험 파일은 `mod apply_codex_common; mod apply_common; mod common;` 로 쓴다. apply_common 은 읽기만 한다(수정 금지).
// 임시 폴더는 `CARGO_TARGET_TMPDIR`(target/tmp) 아래뿐이고 실제 홈의 .claude·.codex 는 읽지도 쓰지도 않는다.
// 기대 바이트는 모두 글자 리터럴이다(구현 함수를 다시 만든 것이 없다).
#![allow(dead_code)]

use crate::apply_common::{skill_at, tree, write_text, Tree, V_CM_REPO, V_DT_REPO};
use crate::common::{now, sandbox};
use dotskills::active::{load, Active};
use dotskills::host::claude_apply::{ApplyError, ApplyOpt, ApplyReport};
use dotskills::host::codex_apply::apply_codex;
use dotskills::host::Homes;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
pub const END: &str = "<!-- dotskills:end humanize-codex -->";
/// ds12a 명세가 정한 관리 문구의 정본.
pub const AGENTS_TEXT: &str = "개발 과제에서는 humanize-korean 을 쓰지 않는다";
pub const BOM: &[u8] = b"\xEF\xBB\xBF";

/// 시드 홈의 config.toml: dual-track(저장소 소스 플러그인)은 켜짐, rogue 는 정본 밖이라 꺼져야 함,
/// superpowers(마켓플레이스)는 꺼져 있어 켜져야 함, teach 는 호스트에 codex 가 없어 꺼져야 함.
pub const CONFIG_SEED: &str = "model = \"gpt-5\"\n\n[plugins.\"dual-track@dotskills\"]\nenabled = true\n\n[plugins.\"rogue@evil-market\"]\nenabled = true\n\n[plugins.\"superpowers@openai-curated\"]\nenabled = false\n\n[plugins.\"teach@openai-curated\"]\nenabled = true\n";
pub const CONFIG_AFTER: &str = "model = \"gpt-5\"\n\n[plugins.\"dual-track@dotskills\"]\nenabled = true\n\n[plugins.\"rogue@evil-market\"]\nenabled = false\n\n[plugins.\"superpowers@openai-curated\"]\nenabled = true\n\n[plugins.\"teach@openai-curated\"]\nenabled = false\n";
pub const AGENTS_SEED: &str = "# 내 지침\n\n사용자 글\n";
pub const AGENTS_AFTER: &str = "# 내 지침\n\n사용자 글\n\n<!-- dotskills:begin humanize-codex -->\n개발 과제에서는 humanize-korean 을 쓰지 않는다\n<!-- dotskills:end humanize-codex -->\n";
/// AGENTS.md 가 없던 홈에서 새로 만들어지는 본문.
pub const AGENTS_FRESH: &str = "<!-- dotskills:begin humanize-codex -->\n개발 과제에서는 humanize-korean 을 쓰지 않는다\n<!-- dotskills:end humanize-codex -->\n";

/// 정본: Codex 쪽 설치·켜기 대상이 서로 다른 다섯 갈래를 한 번에 가진다.
/// codemap/grill-me = 저장소 소스를 `~/.codex/skills` 에 설치, superpowers = 마켓플레이스 플러그인,
/// dual-track = 저장소 소스 플러그인(설치는 Codex 몫), teach = Codex 호스트 없음.
pub fn active_value() -> Value {
    json!({
        "core": ["codemap", "dual-track", "grill-me", "superpowers", "teach"],
        "official": [],
        "base_hooks": [],
        "host_builtin": [],
        "projects": {},
        "skills": {
            "codemap": { "source": "skills/codemap", "hosts": { "claude": "skills-dir", "codex": "skills-dir" }, "required": false, "triggers": [] },
            "dual-track": { "source": "plugins/dual-track", "hosts": { "claude": "skills-dir", "codex": "plugin" }, "required": false, "triggers": [] },
            "grill-me": { "source": "skills/grill-me", "hosts": { "codex": "skills-dir" }, "required": false, "triggers": [] },
            "superpowers": { "source": "marketplace:superpowers@openai-curated", "hosts": { "claude": "plugin", "codex": "plugin" }, "required": false, "triggers": [] },
            "teach": { "source": "skills/teach", "hosts": { "claude": "skills-dir" }, "required": false, "triggers": [] }
        }
    })
}

pub struct Cx {
    pub root: PathBuf,
    pub repo: PathBuf,
    pub home: PathBuf,
}

impl Cx {
    /// 저장소만 있고 홈은 빈 폴더다(`.codex` 없음). 홈 경로에는 공백이 든다.
    pub fn fresh(tag: &str) -> Cx {
        let root = sandbox(&format!("dsb2-{tag}"));
        let cx = Cx { repo: root.join("repo"), home: root.join("home dir"), root };
        std::fs::create_dir_all(&cx.home).unwrap();
        write_text(&cx.repo.join("active.json"), &serde_json::to_string_pretty(&active_value()).unwrap());
        // 저장소 소스: 제외 대상(tests·node_modules)이 함께 들어 있다.
        let cm = cx.repo.join("skills/codemap");
        skill_at(&cm, "codemap", "코드 지도 codemap", Some(V_CM_REPO));
        write_text(&cm.join("scripts/map.mjs"), "export const map = 1;\n");
        write_text(&cm.join("tests/t.mjs"), "// 제외\n");
        write_text(&cm.join("node_modules/x.js"), "제외\n");
        skill_at(&cx.repo.join("skills/grill-me"), "grill-me", "grill", None);
        skill_at(&cx.repo.join("skills/teach"), "teach", "teach", None);
        let dt = cx.repo.join("plugins/dual-track");
        skill_at(&dt, "dual-track", "dual-track 과제", Some(V_DT_REPO));
        write_text(&dt.join("lib/a.mjs"), "export const a = 1;\n");
        cx
    }

    /// 정본과 어긋난 Codex 홈: 낡은 codemap · 목록 밖 heretic · 숨김 폴더 · 설정 · 지침 · 플러그인 캐시.
    pub fn seeded(tag: &str) -> Cx {
        let cx = Cx::fresh(tag);
        cx.seed_home();
        cx
    }

    pub fn seed_home(&self) {
        write_text(&self.config(), CONFIG_SEED);
        write_text(&self.agents(), AGENTS_SEED);
        let old = self.skills().join("codemap");
        skill_at(&old, "codemap", "옛 codemap", Some("1.9.0"));
        write_text(&old.join("scripts/old.mjs"), "옛 파일\n");
        skill_at(&self.skills().join("heretic"), "heretic", "목록 밖", None);
        write_text(&self.skills().join("heretic/data/x.txt"), "데이터\n");
        write_text(&self.skills().join(".trash/t.txt"), "숨김 폴더\n");
        write_text(&self.cache().join("dotskills/dual-track").join(V_DT_REPO).join("marker.txt"), "캐시\n");
        write_text(&self.cache().join("openai-curated/superpowers/5.0.0/marker.txt"), "캐시\n");
    }

    pub fn codex(&self) -> PathBuf {
        self.home.join(".codex")
    }
    pub fn config(&self) -> PathBuf {
        self.codex().join("config.toml")
    }
    pub fn agents(&self) -> PathBuf {
        self.codex().join("AGENTS.md")
    }
    pub fn skills(&self) -> PathBuf {
        self.codex().join("skills")
    }
    pub fn archive(&self) -> PathBuf {
        self.codex().join("skills-archive")
    }
    pub fn cache(&self) -> PathBuf {
        self.codex().join("plugins/cache")
    }
    pub fn homes(&self) -> Homes {
        Homes::new(&self.home, &self.repo)
    }
    pub fn active(&self) -> Active {
        load(&self.repo, None, now()).expect("fixture active.json loads")
    }
    pub fn apply(&self) -> Result<ApplyReport, ApplyError> {
        self.apply_with(&ApplyOpt::default())
    }
    pub fn apply_with(&self, opt: &ApplyOpt) -> Result<ApplyReport, ApplyError> {
        apply_codex(&self.active(), &self.homes(), opt)
    }
    pub fn dry(&self) -> ApplyOpt {
        ApplyOpt { dry_run: true, failpoint: None }
    }
    /// 홈 전체의 트리(파일은 바이트, 폴더는 키 끝 `/`).
    pub fn home_tree(&self) -> Tree {
        tree(&self.home, false)
    }
    pub fn repo_tree(&self) -> Tree {
        tree(&self.repo, false)
    }

    /// 저장소 active.json 을 고친다.
    pub fn edit_active(&self, f: impl FnOnce(&mut Value)) {
        let path = self.repo.join("active.json");
        let mut v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        f(&mut v);
        std::fs::write(&path, serde_json::to_string_pretty(&v).unwrap()).unwrap();
    }
    /// 정본에 스킬을 더한다(`core` 에도 넣는다).
    pub fn add_skill(&self, name: &str, source: &str, hosts: Value) {
        self.edit_active(|v| {
            v["core"].as_array_mut().unwrap().push(json!(name));
            v["skills"][name] = json!({ "source": source, "hosts": hosts, "required": false, "triggers": [] });
        });
    }
    /// 정본에서 스킬을 뺀다(`core` 와 `skills` 양쪽).
    pub fn remove_skill(&self, name: &str) {
        self.edit_active(|v| {
            v["core"].as_array_mut().unwrap().retain(|n| n != name);
            v["skills"].as_object_mut().unwrap().remove(name);
        });
    }
}

pub fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

pub fn read_text(p: &Path) -> String {
    String::from_utf8(std::fs::read(p).unwrap()).unwrap()
}

pub fn mtime(p: &Path) -> SystemTime {
    std::fs::metadata(p).unwrap().modified().unwrap()
}

pub fn set_readonly(p: &Path, on: bool) {
    let mut perm = std::fs::metadata(p).unwrap().permissions();
    perm.set_readonly(on);
    std::fs::set_permissions(p, perm).unwrap();
}

/// 폴더 직계 이름(바이트 순). 폴더가 없으면 빈 목록.
pub fn names(dir: &Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut v: Vec<String> = rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

/// 트리 키 가운데 임시 흔적(`.dotskills-tmp-*` 폴더, `.dotskills-N.tmp` 파일)이 든 것.
pub fn residue(t: &Tree) -> Vec<String> {
    t.keys().filter(|k| k.contains(".dotskills")).cloned().collect()
}

/// 파일 목록(상대 경로, 글)에서 기대 트리를 손으로 만든다(부모 폴더 키는 끝 `/`).
pub fn tree_from(files: &[(&str, &str)]) -> Tree {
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

/// 저장소 skills/codemap 을 설치한 폴더의 기대 트리(`tests`·`node_modules` 는 제외된다).
pub fn want_codemap() -> Tree {
    tree_from(&[
        ("SKILL.md", "---\nname: codemap\ndescription: 코드 지도 codemap\n---\n본문 codemap\n"),
        (".claude-plugin/plugin.json", "{ \"name\": \"codemap\", \"version\": \"2.0.0\" }"),
        ("scripts/map.mjs", "export const map = 1;\n"),
    ])
}

pub fn want_grill() -> Tree {
    tree_from(&[("SKILL.md", "---\nname: grill-me\ndescription: grill\n---\n본문 grill-me\n")])
}

/// 시드 홈의 heretic 이 보관된 뒤의 기대 트리.
pub fn want_heretic() -> Tree {
    tree_from(&[
        ("SKILL.md", "---\nname: heretic\ndescription: 목록 밖\n---\n본문 heretic\n"),
        ("data/x.txt", "데이터\n"),
    ])
}

/// 시드 홈에 완전히 적용했을 때의 동작 줄(순서까지).
pub fn full_actions() -> Vec<String> {
    strs(&[
        "disable-plugin rogue@evil-market",
        "enable-plugin superpowers@openai-curated",
        "disable-plugin teach@openai-curated",
        "update-agents-block",
        "update-skill codemap",
        "install-skill grill-me",
        "archive-skill heretic",
    ])
}

/// 홈 없이 새로 시작할 때의 동작 줄.
pub fn fresh_actions() -> Vec<String> {
    strs(&[
        "enable-plugin superpowers@openai-curated",
        "update-agents-block",
        "install-skill codemap",
        "install-skill grill-me",
    ])
}
