use crate::host::claude_apply::ApplyOpt;
use crate::host::codex_apply::apply_codex;
use crate::host::Homes;

// 뼈대(ds12b3): `dotskills apply --host codex` 의 명령줄. 본체는 Codex 가 채운다. 규칙의 단일 진실은 `.dualtrack/ds12b3/spec.md` 와
// `engine/tests/apply_codex_cli*.rs` 다. 공개 모양은 바꾸지 않는다.

/// `dotskills apply --host codex …` 에서 `apply` 뒤의 인자를 해석해 `apply_codex` 를 부르고 출력한 뒤 종료 코드를 돌려준다.
pub fn run(args: &[String]) -> i32 {
    use std::path::PathBuf;
    let mut repo = PathBuf::from(".");
    let mut home: Option<PathBuf> = None;
    let mut local = None;
    let mut now = chrono::Utc::now();
    let mut dry_run = false;
    let mut seen = std::collections::BTreeSet::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if !seen.insert(arg.as_str()) { eprintln!("error[usage]: duplicate option"); return 2; }
        if arg == "--dry-run" { dry_run = true; continue; }
        if !matches!(arg.as_str(), "--host" | "--repo" | "--home" | "--local" | "--now") {
            eprintln!("error[usage]: unknown option"); return 2;
        }
        let Some(value) = iter.next().filter(|v| !v.starts_with("--")) else { eprintln!("error[usage]: missing value"); return 2; };
        match arg.as_str() {
            "--host" if value != "codex" => { eprintln!("error[usage]: unsupported host"); return 2; },
            "--repo" => repo = value.into(),
            "--home" => home = Some(value.into()),
            "--local" => local = Some(PathBuf::from(value)),
            "--now" => match chrono::DateTime::parse_from_rfc3339(value) {
                Ok(t) => now = t.with_timezone(&chrono::Utc),
                Err(_) => { eprintln!("error[usage]: invalid time"); return 2; }
            },
            _ => (),
        }
    }
    let home = home.or_else(|| std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from));
    let Some(home) = home.filter(|p| !p.as_os_str().is_empty() && p.is_dir()) else { eprintln!("error[home-missing]: home directory not found"); return 2; };
    let active = match crate::active::load(&repo, local.as_deref(), now) {
        Ok(v) => v,
        Err(e) => { eprintln!("error[{}]: {}", e.code(), e.message); return 2; }
    };
    let report = match apply_codex(&active, &Homes::new(home, repo), &ApplyOpt { dry_run, failpoint: None }) {
        Ok(r) => r,
        Err(e) => {
            let mut lines = e.message.lines();
            let message = lines.next().unwrap_or("");
            for line in lines { println!("{line}"); }
            eprintln!("error[{}]: {message}", e.code);
            return if e.code == "host-unreadable" { 2 } else { 1 };
        }
    };
    for action in &report.actions { println!("{} {action}", if dry_run { "plan" } else { "apply" }); }
    if dry_run { if report.actions.is_empty() { println!("nochange"); } return 0; }
    println!("tokens codex {}", report.tokens);
    for drift in &report.remaining { println!("remaining {drift}"); }
    if !report.remaining.is_empty() { eprintln!("error[drift-remains]: differences remain"); return 1; }
    println!("{}", if report.actions.is_empty() { "nochange" } else { "ok" });
    0
}
