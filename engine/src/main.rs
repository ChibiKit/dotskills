use chrono::{DateTime, Utc};
use std::path::PathBuf;

fn main() {
    std::process::exit(run());
}

fn run() -> i32 {
    let all: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    // 도구를 쓸 때마다 불리므로 다른 명령보다 먼저 본다.
    if all.first().is_some_and(|a| a == "hook") {
        return dotskills::hook::run(&all[1..]);
    }
    if all.len() == 1 && all[0] == "--version" {
        println!("dotskills {}", env!("CARGO_PKG_VERSION"));
        return 0;
    }
    if all.first().and_then(|a| a.to_str()) == Some("db") {
        return dotskills::db::run(&all[1..]);
    }
    #[cfg(dotskills_private)]
    match all.first().and_then(|a| a.to_str()) {
        Some("release-tests") => return dotskills::release_tests::run(&all[1..]),
        Some("relay") => return dotskills::relay::run(&all[1..]),
        _ => {}
    }
    if let Some(code) = dotskills::scripts::run(&all) {
        return code;
    }
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if argv.first().is_some_and(|a| a == "runtime") {
        return dotskills::runtime_db::run(&argv[1..]);
    }
    #[cfg(dotskills_private)]
    if let Some(code) = dotskills::private_cli::run(&argv) {
        return code;
    }
    if argv.first().map(String::as_str) == Some("map") {
        return dotskills::map::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("hub") {
        return dotskills::hub::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("context") {
        return dotskills::context::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("tmp-clean") {
        return dotskills::tmpclean::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("check") {
        return dotskills::check::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("apply") {
        if argv[1..].windows(2).any(|pair| pair[0] == "--host" && pair[1] == "codex") {
            return dotskills::host::codex_cli::run(&argv[1..]);
        }
        return dotskills::host::claude_apply::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("guard") {
        return dotskills::guard::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("project") {
        return dotskills::project::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("vendor") {
        return dotskills::vendor::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("review") {
        eprintln!("error[usage]: review: 아직 없음");
        return 2;
    }
    if argv.first().map(String::as_str) == Some("required-block") {
        return dotskills::triggers::run(&argv[1..]);
    }
    if argv.first().map(String::as_str) == Some("alert-block") {
        return dotskills::inject::run(&argv[1..]);
    }
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("active"))
        || args.next().as_deref() != Some(std::ffi::OsStr::new("validate"))
    {
        return 2;
    }
    let mut repo = PathBuf::from(".");
    let mut local = None;
    let mut now = Utc::now();
    while let Some(arg) = args.next() {
        let Some(value) = args.next() else {
            return 2;
        };
        if value.to_str().is_some_and(|s| s.starts_with("--")) {
            return 2;
        }
        match arg.to_str() {
            Some("--repo") => repo = value.into(),
            Some("--local") => local = Some(PathBuf::from(value)),
            Some("--now") => {
                let Some(text) = value.to_str() else {
                    return 2;
                };
                let Ok(time) = DateTime::parse_from_rfc3339(text) else {
                    return 2;
                };
                now = time.with_timezone(&Utc);
            }
            _ => return 2,
        }
    }
    match dotskills::active::load(&repo, local.as_deref(), now) {
        Ok(active) => {
            println!("ok");
            for warning in active.warnings {
                eprintln!("warning[{}]: {}", warning.code, warning.message);
            }
            0
        }
        Err(error) => {
            eprintln!("error[{}]: {}", error.code(), error.message);
            1
        }
    }
}
