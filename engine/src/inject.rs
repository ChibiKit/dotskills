use crate::check::{Drift, Report, Warn};
use chrono::{DateTime, Utc};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Host {
    Claude,
    Codex,
}
impl Host {
    pub fn parse(s: &str) -> Option<Host> {
        match s {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            _ => None,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
        }
    }
}
pub const MAX_LINES: usize = 10;
pub const MAX_NAME_CHARS: usize = 80;

fn clean(s: &str) -> String {
    let chars: Vec<char> = s
        .chars()
        .map(|c| {
            if c <= '\u{1f}' || c == '\u{7f}' || c == '\u{2028}' || c == '\u{2029}' {
                '?'
            } else {
                c
            }
        })
        .collect();
    if chars.len() > MAX_NAME_CHARS {
        chars[..MAX_NAME_CHARS - 1].iter().collect::<String>() + "…"
    } else {
        chars.iter().collect()
    }
}
pub fn render_alert(report: &Report, host: Host) -> String {
    let prefix = format!("{}:", host.as_str());
    let lines: Vec<String> = report
        .drifts
        .iter()
        .filter_map(|d| {
            let (name, kind, versions) = match d {
                Drift::Extra(n) => (n, "목록 밖 켜짐", None),
                Drift::Missing(n) => (n, "목록 안 없음", None),
                Drift::Disabled(n) => (n, "꺼져 있음", None),
                Drift::VersionMismatch { name, want, have } => {
                    (name, "버전 다름", Some((want, have)))
                }
            };
            name.strip_prefix(&prefix).map(|n| {
                let mut s = format!("- {}: {}", kind, clean(n));
                if let Some((want, have)) = versions {
                    s.push_str(&format!(
                        " (저장소 {}, 설치본 {})",
                        clean(want),
                        clean(have)
                    ));
                }
                s
            })
        })
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    let mut out = format!("## dotskills 드리프트 경보 ({0})\n정본(active.json)과 이 PC 의 {0} 설정이 다릅니다({1}건). 이번 답변 첫머리에 사용자에게 한 줄로 알리세요. 고치기 전에 `dotskills check` 로 확인하게 하세요.", host.label(), lines.len());
    for line in lines.iter().take(MAX_LINES) {
        out.push('\n');
        out.push_str(line);
    }
    if lines.len() > MAX_LINES {
        out.push_str(&format!("\n- …외 {}건", lines.len() - MAX_LINES));
    }
    out
}
pub fn report_from_json(text: &str) -> Result<Report, String> {
    let v: serde_json::Value =
        serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
    let obj = v.as_object().ok_or("object")?;
    obj.get("ok").and_then(|x| x.as_bool()).ok_or("ok")?;
    let mut drifts = Vec::new();
    for item in obj
        .get("drifts")
        .and_then(|x| x.as_array())
        .ok_or("drifts")?
    {
        let host = item
            .get("host")
            .and_then(|x| x.as_str())
            .and_then(Host::parse)
            .ok_or("host")?;
        let name = item.get("name").and_then(|x| x.as_str()).ok_or("name")?;
        let full = format!("{}:{}", host.as_str(), name);
        drifts.push(
            match item.get("kind").and_then(|x| x.as_str()).ok_or("kind")? {
                "extra" => Drift::Extra(full),
                "missing" => Drift::Missing(full),
                "disabled" => Drift::Disabled(full),
                "version_mismatch" => Drift::VersionMismatch {
                    name: full,
                    want: item
                        .get("want")
                        .and_then(|x| x.as_str())
                        .ok_or("want")?
                        .to_owned(),
                    have: item
                        .get("have")
                        .and_then(|x| x.as_str())
                        .ok_or("have")?
                        .to_owned(),
                },
                _ => return Err("kind".into()),
            },
        );
    }
    let mut warnings = Vec::new();
    for item in obj
        .get("warnings")
        .and_then(|x| x.as_array())
        .ok_or("warnings")?
    {
        let code = match item.get("code").and_then(|x| x.as_str()) {
            Some("unmanaged-missing") => "unmanaged-missing",
            _ => return Err("warning code".into()),
        };
        warnings.push(Warn {
            code,
            name: item
                .get("name")
                .and_then(|x| x.as_str())
                .ok_or("warning name")?
                .to_owned(),
        });
    }
    Ok(Report { drifts, warnings })
}
fn execute(args: &[String]) -> Option<()> {
    let mut host = None;
    let mut repo = None;
    let mut home = None;
    let mut local = None;
    let mut input = None;
    let mut now = Utc::now();
    let mut it = args.iter();
    while let Some(key) = it.next() {
        let val = it
            .next()
            .filter(|v| !v.is_empty() && !v.starts_with("--"))?;
        match key.as_str() {
            "--host" => host = Some(Host::parse(val)?),
            "--repo" => repo = Some(PathBuf::from(val)),
            "--home" => home = Some(PathBuf::from(val)),
            "--local" => local = Some(PathBuf::from(val)),
            "--check-json" => input = Some(PathBuf::from(val)),
            "--now" => now = DateTime::parse_from_rfc3339(val).ok()?.with_timezone(&Utc),
            _ => return None,
        }
    }
    let host = host?;
    let home = home.or_else(|| {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
    });
    let report = if let Some(input) = input {
        report_from_json(&std::fs::read_to_string(input).ok()?).ok()?
    } else {
        let repo = repo.or_else(|| {
            std::env::var_os("DOTSKILLS_REPO")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })?;
        let h = home.clone().filter(|p| p.is_dir())?;
        let active = crate::active::load(&repo, local.as_deref(), now).ok()?;
        crate::check::report(&active, &crate::host::Homes::new(h, repo)).ok()?
    };
    if let Some(dsh) = std::env::var_os("DOTSKILLS_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".dotskills")))
    {
        let _ = crate::state::write_state(&crate::state::state_path(&dsh), &report, now);
    }
    let block = render_alert(&report, host);
    if !block.is_empty() {
        println!("{block}");
    }
    Some(())
}
pub fn run(args: &[String]) -> i32 {
    let old = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let _ = std::panic::catch_unwind(|| execute(args));
    std::panic::set_hook(old);
    0
}
