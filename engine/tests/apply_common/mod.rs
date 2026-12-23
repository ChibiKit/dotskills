// ds11 계약 시험 공용 도구(가짜 HOME·저장소 조립, 트리 비교). 계약의 일부라서 구현 과제가 고칠 수 없다.
// 시험 파일은 `mod common; mod apply_common;` 로 쓴다. 실제 HOME·저장소는 읽지도 쓰지도 않는다.
#![allow(dead_code)]

use crate::common::*;
use dotskills::active::{load, Active};
use dotskills::check::report;
use dotskills::host::Homes;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

pub const V_CM_REPO: &str = "2.0.0"; // 저장소 skills/codemap
pub const V_DT_REPO: &str = "1.3.3"; // 저장소 plugins/dual-track

/// `E:\a\b` → `E:/a/b` (슬래시 형태).
pub fn fwd(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// `E:\a\b` → `/e/a/b` (MSYS·Git Bash 형태). 드라이브 글자가 없으면 슬래시 형태 그대로.
pub fn msys(p: &Path) -> String {
    let f = fwd(p);
    let b = f.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        format!("/{}{}", (b[0] as char).to_ascii_lowercase(), &f[2..])
    } else {
        f
    }
}

/// JSON 문자열 안에 넣는 역슬래시 형태(`E:\\a\\b`).
pub fn bs_json(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "\\\\")
}

/// 가짜 홈의 settings.json 기본 본문(LF · 2칸 들여쓰기 · 끝 줄바꿈 없음). `home` 은 `Ax.home`.
/// `<home>/.claude/hooks/` 안의 humanize-korean-hook · parallel-work-hook 은 정본 밖이라 제거 대상이고,
/// github-rate-hook · dotskills-wip-hook(base_hooks)과 정본 스킬 폴더 안의 훅은 남는다.
pub fn settings_base(home: &Path) -> String {
    SETTINGS_TEMPLATE
        .replace("@FWD@", &fwd(home))
        .replace("@BS@", &bs_json(home))
        .replace("@MSYS@", &msys(home))
}

const SETTINGS_TEMPLATE: &str = r#"{
  "model": "opus",
  "permissions": {
    "allow": [
      "Bash(git status:*)"
    ]
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"@FWD@/.claude/hooks/github-rate-hook.js\"",
            "timeout": 5
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": [
              "@BS@\\.claude\\hooks\\humanize-korean-hook.js"
            ],
            "timeout": 10
          }
        ]
      },
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": [
              "@BS@\\.claude\\hooks\\parallel-work-hook.js"
            ],
            "timeout": 10
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bash \"@MSYS@/.claude/skills/codemap/hooks/stop-hook\""
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": [
              "@BS@\\.claude\\hooks\\dotskills-wip-hook.js"
            ]
          }
        ]
      }
    ]
  },
  "enabledPlugins": {
    "superpowers@claude-plugins-official": false,
    "github@claude-plugins-official": true,
    "rogue@evil-market": true,
    "old@x": false
  },
  "theme": "dark"
}"#;

/// SETTINGS_BASE 에 apply 가 해야 할 일을 글자 단위로 적용한 기대 본문(LF).
/// 켜기 1(superpowers) · 끄기 1(rogue) · `UserPromptSubmit` 이벤트 키 통째 제거(앞 요소 끝부터 이 요소 끝까지).
pub fn settings_expected_lf(home: &Path) -> String {
    let b = settings_base(home)
        .replace(
            "\"superpowers@claude-plugins-official\": false",
            "\"superpowers@claude-plugins-official\": true",
        )
        .replace("\"rogue@evil-market\": true", "\"rogue@evil-market\": false");
    let a = b.find(",\n    \"UserPromptSubmit\"").unwrap();
    let z = b.find(",\n    \"Stop\"").unwrap();
    format!("{}{}", &b[..a], &b[z..])
}

pub fn write_text(p: &Path, s: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, s.as_bytes()).unwrap();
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

pub struct Ax {
    pub root: PathBuf,
    pub repo: PathBuf,
    pub home: PathBuf,
}

impl Ax {
    /// 정본과 어긋난 가짜 홈(드리프트 다섯 종류): 낡은 codemap · 일치하는 dual-track · 목록 밖 스킬 3(heretic·youtube-research·synced)
    /// · 꺼져 있어야 할 플러그인 · 목록 밖 훅 둘.
    pub fn new(tag: &str) -> Ax {
        let root = sandbox(&format!("ds11-{tag}"));
        let ax = Ax {
            repo: root.join("repo"),
            home: root.join("home dir"), // 공백이 든 경로(RF-5)
            root,
        };
        std::fs::create_dir_all(&ax.home).unwrap();
        write_text(
            &ax.repo.join("active.json"),
            &serde_json::to_string_pretty(&active_json()).unwrap(),
        );
        // 저장소 소스: 제외 대상(tests·reviews·.git·node_modules)이 함께 들어 있다.
        let cm = ax.repo.join("skills/codemap");
        skill_at(&cm, "codemap", "코드 지도 codemap", Some(V_CM_REPO));
        write_text(&cm.join("scripts/map.mjs"), "export const map = 1;\n");
        write_text(&cm.join("tests/t.mjs"), "// 제외\n");
        write_text(&cm.join("reviews/r.md"), "제외\n");
        write_text(&cm.join("node_modules/x.js"), "제외\n");
        write_text(&cm.join(".git/HEAD"), "ref: x\n");
        let dt = ax.repo.join("plugins/dual-track");
        skill_at(&dt, "dual-track", "dual-track 과제", Some(V_DT_REPO));
        write_text(&dt.join("lib/a.mjs"), "export const a = 1;\n");
        // 홈
        let cs = ax.skills();
        let old = cs.join("codemap");
        skill_at(&old, "codemap", "옛 codemap", Some("1.9.0"));
        write_text(&old.join("scripts/old.mjs"), "옛 파일\n");
        let dtd = cs.join("dual-track");
        skill_at(&dtd, "dual-track", "dual-track 과제", Some(V_DT_REPO));
        write_text(&dtd.join("lib/a.mjs"), "export const a = 1;\n");
        skill_at(&cs.join("heretic"), "heretic", "목록 밖", None);
        write_text(&cs.join("heretic/data/x.txt"), "데이터\n");
        skill_at(&cs.join("youtube-research"), "youtube-research", "목록 밖", None);
        skill_at(&cs.join("synced/abc"), "abc", "스킬이 아닌 묶음 폴더 안", None);
        write_text(&cs.join(".trash/t.txt"), "숨김 폴더\n");
        write_text(&cs.join("README.md"), "폴더가 아닌 파일\n");
        write_text(&ax.settings(), &settings_base(&ax.home));
        ax
    }

    /// 훅 동작 줄에 찍히는 글자(명령 + 공백 + 인자들, JSON 을 푼 원문). 예: `node E:\..\home dir\.claude\hooks\x.js`.
    pub fn hook_line_path(&self, rel: &str) -> String {
        format!("{}\\{}", self.home.display(), rel.replace('/', "\\"))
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
    pub fn settings(&self) -> PathBuf {
        self.claude().join("settings.json")
    }
    pub fn settings_bytes(&self) -> Vec<u8> {
        std::fs::read(self.settings()).unwrap()
    }
    pub fn settings_text(&self) -> String {
        String::from_utf8(self.settings_bytes()).unwrap()
    }
    pub fn dotskills(&self) -> PathBuf {
        self.home.join(".dotskills")
    }
    pub fn lock(&self) -> PathBuf {
        self.dotskills().join("apply.lock")
    }
    pub fn backups(&self) -> PathBuf {
        self.dotskills().join("backups")
    }
    /// 백업 id 목록(폴더 이름, 바이트 순).
    pub fn backup_ids(&self) -> Vec<String> {
        let mut v: Vec<String> = match std::fs::read_dir(self.backups()) {
            Ok(rd) => rd
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect(),
            Err(_) => vec![],
        };
        v.sort();
        v
    }

    pub fn homes(&self) -> Homes {
        Homes::new(&self.home, &self.repo)
    }
    pub fn active(&self) -> Active {
        load(&self.repo, None, now()).expect("fixture active.json loads")
    }
    /// 정본과의 차이(`check` 와 같은 판정). 비면 일치.
    pub fn drifts(&self) -> Vec<String> {
        report(&self.active(), &self.homes())
            .expect("hosts readable")
            .drifts
            .iter()
            .map(|d| format!("{d:?}"))
            .collect()
    }

    /// `dotskills <args>` — HOME·USERPROFILE 은 존재하지 않는 미끼 폴더(실제 홈을 읽는 구현을 잡는다).
    pub fn raw(&self, args: &[&str]) -> Output {
        self.command(args).output().expect("run dotskills")
    }
    /// 부모 환경을 상속하지 않는 실행(설계 5.11 "실행 환경 변수 상속"): `DUALTRACK_*`·`CI`·`PATH`·`CARGO_*` 를 지우고
    /// 윈도가 꼭 필요로 하는 `SystemRoot` 와 E: 아래 임시 폴더(TEMP·TMP), 미끼 홈(HOME·USERPROFILE)만 준다.
    pub fn command(&self, args: &[&str]) -> Command {
        let decoy = self.root.join("decoy-home");
        let tmp = self.root.join("tmp-env");
        std::fs::create_dir_all(&tmp).unwrap();
        let mut c = Command::new(env!("CARGO_BIN_EXE_dotskills"));
        c.args(args).env_clear();
        if let Some(v) = std::env::var_os("SystemRoot") {
            c.env("SystemRoot", v);
        }
        c.env("USERPROFILE", &decoy).env("HOME", &decoy).env("TEMP", &tmp).env("TMP", &tmp);
        c
    }
    /// `dotskills apply --host claude --repo R --home H <extra>`
    pub fn apply(&self, extra: &[&str]) -> Output {
        let mut a = vec![
            "apply",
            "--host",
            "claude",
            "--repo",
            self.repo.to_str().unwrap(),
            "--home",
            self.home.to_str().unwrap(),
        ];
        a.extend_from_slice(extra);
        self.raw(&a)
    }
    pub fn restore(&self, id: &str) -> Output {
        self.raw(&["apply", "--restore", id, "--home", self.home.to_str().unwrap()])
    }
    /// 홈 전체의 트리(`.dotskills` 포함).
    pub fn home_tree(&self) -> Tree {
        tree(&self.home, false)
    }
    /// `.dotskills` 를 뺀 홈 트리(백업·잠금 폴더를 무시하고 원래 설정만 비교).
    pub fn home_tree_wo_state(&self) -> Tree {
        tree(&self.home, true)
    }
}

pub fn code(o: &Output) -> i32 {
    o.status.code().expect("exit code")
}

/// 파일은 바이트, 폴더는 키 끝 `/`(값 비어 있음), 링크(심볼릭·정션)는 키 끝 `@`(값 비어 있음 — 따라가지 않는다).
pub type Tree = BTreeMap<String, Vec<u8>>;

pub fn tree(root: &Path, skip_dotskills: bool) -> Tree {
    fn walk(base: &Path, d: &Path, skip: bool, out: &mut Tree) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let rel = e
                .path()
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if skip && rel == ".dotskills" {
                continue;
            }
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            let ft = md.file_type();
            if ft.is_symlink() {
                out.insert(format!("{rel}@"), vec![]);
            } else if ft.is_dir() {
                out.insert(format!("{rel}/"), vec![]);
                walk(base, &e.path(), skip, out);
            } else {
                out.insert(rel, std::fs::read(e.path()).unwrap());
            }
        }
    }
    let mut out = Tree::new();
    walk(root, root, skip_dotskills, &mut out);
    out
}

/// 명세 "설치 비교" 의 제외 규칙을 적용한 트리: 어느 깊이에서나 제외 폴더·제외 파일 이름, 깊이 1 의 `tests`·`reviews` 폴더.
pub fn installed_tree(dir: &Path) -> Tree {
    const XD: [&str; 8] = [
        ".git",
        "node_modules",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        ".venv",
        ".cache",
    ];
    const XF: [&str; 9] = [
        ".DS_Store",
        "Thumbs.db",
        ".skill-index.json",
        ".skill-sync.json",
        ".skill-sync.json.lock",
        ".in_use",
        ".dotskills.json",
        ".dotskills-verdict.json",
        ".archive-manifest.json",
    ];
    fn walk(base: &Path, d: &Path, depth: usize, out: &mut Tree) {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let ft = e.file_type().unwrap();
            let rel = e
                .path()
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if ft.is_dir() {
                if XD.contains(&name.as_str())
                    || XF.contains(&name.as_str())
                    || (depth == 0 && (name == "tests" || name == "reviews"))
                {
                    continue;
                }
                out.insert(format!("{rel}/"), vec![]);
                walk(base, &e.path(), depth + 1, out);
            } else {
                if XD.contains(&name.as_str()) || XF.contains(&name.as_str()) {
                    continue;
                }
                out.insert(rel, std::fs::read(e.path()).unwrap());
            }
        }
    }
    let mut out = Tree::new();
    walk(dir, dir, 0, &mut out);
    out
}

/// Windows 정션(`mklink /J`, 관리자 권한 불필요). 만들 수 없으면 시험을 실패시킨다(건너뛰지 않는다).
#[cfg(windows)]
pub fn mk_junction(link: &Path, target: &Path) {
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    // 경로에 공백이 있어도 되도록 cmd 의 따옴표 규칙대로 전체를 한 번 더 감싼다.
    use std::os::windows::process::CommandExt;
    let o = Command::new("cmd")
        .args(["/D", "/S"])
        .raw_arg("/C")
        .raw_arg(format!("\"mklink /J \"{}\" \"{}\"\"", link.display(), target.display()))
        .output()
        .expect("run cmd");
    assert!(o.status.success(), "mklink /J failed: {}", text(&o.stderr));
}

/// stdout 의 줄 목록(CRLF 가 섞여도 같게).
pub fn lines(o: &Output) -> Vec<String> {
    text(&o.stdout)
        .lines()
        .map(|l| l.trim_end_matches('\r').to_owned())
        .collect()
}

pub fn err(o: &Output) -> String {
    text(&o.stderr)
}

/// stderr 첫 줄이 `error[<code>]` 로 시작하는지.
pub fn has_error_code(o: &Output, code: &str) -> bool {
    err(o).lines().any(|l| l.starts_with(&format!("error[{code}]")))
}

/// `NNNNNNNN-YYYYMMDDTHHMMSSZ` 꼴(명세 "백업").
pub fn is_backup_id(s: &str) -> bool {
    let b = s.as_bytes();
    s.len() == 25
        && b[..8].iter().all(u8::is_ascii_digit)
        && b[8] == b'-'
        && b[9..17].iter().all(u8::is_ascii_digit)
        && b[17] == b'T'
        && b[18..24].iter().all(u8::is_ascii_digit)
        && b[24] == b'Z'
}

/// stdout 첫 줄 `backup <id>` 에서 id.
pub fn backup_id_of(o: &Output) -> String {
    let l = lines(o);
    let first = l.first().cloned().unwrap_or_default();
    first
        .strip_prefix("backup ")
        .unwrap_or_else(|| panic!("no backup line: {l:?}"))
        .to_owned()
}
