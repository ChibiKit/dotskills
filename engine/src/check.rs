// 뼈대: 동작은 ds02 에서 구현한다.
use crate::active::Active;
use crate::host::{Homes, HostReader};

/// 이름은 `<호스트>:<이름>` 꼴이다(호스트 = claude|codex). Extra 의 이름은 호스트에서 읽은 소문자 이름.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Drift {
    Extra(String),
    Missing(String),
    Disabled(String),
    VersionMismatch {
        name: String,
        want: String,
        have: String,
    },
}

/// 경고(차이가 아님). 지금은 `unmanaged-missing` 하나뿐이다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Warn {
    pub code: &'static str,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub drifts: Vec<Drift>,
    pub warnings: Vec<Warn>,
}

/// 호스트 설정을 못 읽으면 Err(메시지).
pub fn report(active: &Active, homes: &Homes) -> Result<Report, String> {
    let states = [
        crate::host::claude::Claude.enabled(&homes.home),
        crate::host::codex::Codex.enabled(&homes.home),
    ];
    for state in &states {
        if let Some(error) = &state.error {
            return Err(error.clone());
        }
    }
    let expected: std::collections::BTreeSet<String> = active
        .enabled()
        .into_iter()
        .map(|n| n.to_lowercase())
        .collect();
    let mut drifts = Vec::new();
    for (host, state) in ["claude", "codex"].into_iter().zip(&states) {
        for name in state.on.keys() {
            if !expected.contains(name) {
                drifts.push(Drift::Extra(format!("{host}:{name}")));
            }
        }
        let mut missing = Vec::new();
        let mut disabled = Vec::new();
        let mut versions = Vec::new();
        for name in &expected {
            let Some((_, skill)) = active
                .skills
                .iter()
                .find(|(key, _)| key.to_lowercase() == *name)
            else {
                continue;
            };
            if !skill.hosts.keys().any(|h| h.eq_ignore_ascii_case(host)) {
                continue;
            }
            let label = format!("{host}:{name}");
            if let Some(have) = state.on.get(name) {
                if skill.source.starts_with("skills/") || skill.source.starts_with("plugins/") {
                    if let Some(want) = crate::host::version(&homes.repo.join(&skill.source)) {
                        let have = have.as_deref().unwrap_or("unknown");
                        if want != have {
                            versions.push(Drift::VersionMismatch {
                                name: label,
                                want,
                                have: have.to_owned(),
                            });
                        }
                    }
                }
            } else if state.off.contains(name) {
                disabled.push(Drift::Disabled(label));
            } else {
                missing.push(Drift::Missing(label));
            }
        }
        drifts.extend(missing);
        drifts.extend(disabled);
        drifts.extend(versions);
    }
    let mut warnings = Vec::new();
    for name in active.core.iter().chain(&active.official) {
        let name = name.to_lowercase();
        if !active.skills.keys().any(|key| key.to_lowercase() == name)
            && !states.iter().any(|s| s.on.contains_key(&name))
            && !warnings.iter().any(|w: &Warn| w.name == name)
        {
            warnings.push(Warn {
                code: "unmanaged-missing",
                name,
            });
        }
    }
    Ok(Report { drifts, warnings })
}

/// `report` 의 차이만. 읽기 실패는 빈 목록이 아니라 CLI 가 exit 2 로 다룬다(여기서는 빈 목록).
pub fn check(active: &Active, homes: &Homes) -> Vec<Drift> {
    report(active, homes).map(|r| r.drifts).unwrap_or_default()
}

/// `dotskills check ...` 의 `check` 뒤 인자를 받아 종료 코드를 돌려준다.
pub fn run(args: &[String]) -> i32 {
    use std::path::PathBuf;
    let mut repo = PathBuf::from(".");
    let mut home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let mut local = None;
    let mut now = chrono::Utc::now();
    let mut json = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == "--json" {
            json = true;
            continue;
        }
        let Some(value) = iter.next().filter(|v| !v.starts_with("--")) else {
            eprintln!("error[usage]: invalid option or missing value");
            return 2;
        };
        match arg.as_str() {
            "--repo" => repo = value.into(),
            "--home" => home = Some(value.into()),
            "--local" => local = Some(PathBuf::from(value)),
            "--now" => match chrono::DateTime::parse_from_rfc3339(value) {
                Ok(t) => now = t.with_timezone(&chrono::Utc),
                Err(_) => {
                    eprintln!("error[usage]: invalid time");
                    return 2;
                }
            },
            _ => {
                eprintln!("error[usage]: unknown option");
                return 2;
            }
        }
    }
    let Some(home) = home.filter(|p| p.is_dir()) else {
        eprintln!("error[home-missing]: home directory not found");
        return 2;
    };
    let active = match crate::active::load(&repo, local.as_deref(), now) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("error[{}]: {}", e.code(), e.message);
            return 2;
        }
    };
    let result = match report(&active, &Homes::new(home, repo)) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("error[host-unreadable]: {e}");
            return 2;
        }
    };
    if json {
        #[derive(serde::Serialize)]
        struct Item<'a> {
            host: &'a str,
            kind: &'a str,
            name: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            want: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            have: Option<&'a str>,
        }
        #[derive(serde::Serialize)]
        struct Warning<'a> {
            code: &'a str,
            name: &'a str,
        }
        #[derive(serde::Serialize)]
        struct Output<'a> {
            ok: bool,
            drifts: Vec<Item<'a>>,
            warnings: Vec<Warning<'a>>,
        }
        let drifts = result
            .drifts
            .iter()
            .map(|d| {
                let (kind, label, want, have) = match d {
                    Drift::Extra(n) => ("extra", n, None, None),
                    Drift::Missing(n) => ("missing", n, None, None),
                    Drift::Disabled(n) => ("disabled", n, None, None),
                    Drift::VersionMismatch { name, want, have } => (
                        "version_mismatch",
                        name,
                        Some(want.as_str()),
                        Some(have.as_str()),
                    ),
                };
                let (host, name) = label.split_once(':').unwrap();
                Item {
                    host,
                    kind,
                    name,
                    want,
                    have,
                }
            })
            .collect();
        let warnings = result
            .warnings
            .iter()
            .map(|w| Warning {
                code: w.code,
                name: &w.name,
            })
            .collect();
        println!(
            "{}",
            serde_json::to_string(&Output {
                ok: result.drifts.is_empty(),
                drifts,
                warnings
            })
            .unwrap()
        );
    } else {
        println!(
            "{}",
            if result.drifts.is_empty() {
                "ok"
            } else {
                "drift"
            }
        );
        for d in &result.drifts {
            match d {
                Drift::Extra(n) => println!("extra {n}"),
                Drift::Missing(n) => println!("missing {n}"),
                Drift::Disabled(n) => println!("disabled {n}"),
                Drift::VersionMismatch { name, want, have } => {
                    println!("version-mismatch {name} want={want} have={have}")
                }
            }
        }
        for w in &result.warnings {
            eprintln!("warning[{}]: {}", w.code, w.name);
        }
    }
    i32::from(!result.drifts.is_empty())
}
