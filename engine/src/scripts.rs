//! 설치·점검·이관 명령을 저장소의 `scripts/cli.mjs` 에 넘긴다.
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

const COMMANDS: [&str; 6] = ["install", "enable", "disable", "doctor", "uninstall", "migrate"];

fn repository() -> Option<PathBuf> {
    let home = env::var_os("DOTSKILLS_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".dotskills")))?;
    let text = fs::read_to_string(home.join("state").join("repo-path")).ok()?;
    let line = text.lines().next()?.trim_start_matches('\u{feff}').trim();
    (!line.is_empty()).then(|| PathBuf::from(line))
}

/// 스크립트가 맡는 명령이면 실행하고 종료 코드를 돌려준다.
pub fn run(args: &[std::ffi::OsString]) -> Option<i32> {
    let command = args.first()?;
    if !COMMANDS.iter().any(|name| command == OsStr::new(name)) {
        return None;
    }
    let Some(cli) = repository()
        .map(|root| root.join("scripts").join("cli.mjs"))
        .filter(|file| file.is_file())
    else {
        eprintln!("error[scripts]: dotskills 저장소를 찾지 못했습니다. 저장소에서 node scripts/install.mjs 를 실행하십시오");
        return Some(1);
    };
    match Command::new("node").arg(cli).args(args).status() {
        Ok(status) => Some(status.code().unwrap_or(1)),
        Err(e) => {
            eprintln!("error[scripts]: node 를 실행할 수 없습니다: {e}");
            Some(1)
        }
    }
}
