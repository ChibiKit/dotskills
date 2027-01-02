//! 엔진이 직접 처리하지 않는 명령을 저장소의 `scripts/cli.mjs` 에 넘긴다.
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

/// `scripts/cli.mjs` 의 명령 표에서 엔진이 처리하는 `map`·`hub`·`context`·`tmp-clean` 을 뺀 것과 도움말. `engine/tests/workflow/scripts_cli.rs` 가 두 표를 견준다.
const COMMANDS: [&str; 16] = [
    "install", "worker", "enable", "disable", "doctor", "uninstall", "migrate", "instructions", "guide", "test-affected", "eval-gate", "hook-mode", "dm", "--help", "-h", "help",
];

/// 저장소나 node 가 없을 때의 도움말. 이 엔진만으로 되는 명령을 적고, 저장소가 필요한 명령은 `COMMANDS` 에서 가져와 잇는다.
const STANDALONE: &str = "dotskills <command>

  --help     이 도움말
  --version  엔진의 판
  hub        명세·이슈·소유권·증거를 두는 작업 허브
  context    search | stats | prune   줄여 둔 출력
  map        index | query <keywords...> | check   모듈 지도
  tmp-clean  임시 폴더 정리

  위 명령은 이 엔진만으로 됩니다. 상세 옵션은 hub·context·map·tmp-clean 의 --help 참조.
  저장소를 이으려면 dotskills 저장소에서 node scripts/install.mjs 를 실행하십시오.";

fn is_help(command: &OsStr) -> bool {
    ["--help", "-h", "help"].iter().any(|name| command == OsStr::new(name))
}

fn print_standalone_help() {
    let scripts: Vec<&str> = COMMANDS.into_iter().filter(|name| !is_help(OsStr::new(name))).collect();
    println!("{STANDALONE}\n  저장소와 node 가 필요한 명령: {}", scripts.join(", "));
}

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
        if is_help(command) {
            print_standalone_help();
            return Some(0);
        }
        eprintln!("error[scripts]: dotskills 저장소를 찾지 못했습니다. 저장소에서 node scripts/install.mjs 를 실행하십시오");
        return Some(1);
    };
    match Command::new("node").arg(cli).args(args).status() {
        Ok(status) => Some(status.code().unwrap_or(1)),
        Err(_) if is_help(command) => {
            print_standalone_help();
            Some(0)
        }
        Err(e) => {
            eprintln!("error[scripts]: node 를 실행할 수 없습니다: {e}");
            Some(1)
        }
    }
}
