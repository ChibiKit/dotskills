//! 엔진이 `scripts/cli.mjs` 에 넘기는 명령. 스크립트에 명령을 더하고 엔진에 적지 않으면 설치된 `dotskills` 만 종료 코드 2 로 끝난다.
use crate::hook_common::repo;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

/// 엔진이 스스로 처리해 넘기지 않는 스크립트 명령.
const NATIVE: [&str; 2] = ["map", "hub"];

struct Home(tempfile::TempDir);

impl Home {
    fn new(root: &Path) -> Self {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir_all(home.path().join("dot/state")).unwrap();
        fs::write(home.path().join("dot/state/repo-path"), format!("{}\n", root.display())).unwrap();
        Self(home)
    }

    fn run(&self, args: &[&str]) -> Output {
        let home = self.0.path();
        let mut command = Command::new(env!("CARGO_BIN_EXE_dotskills"));
        command.args(args).current_dir(repo("")).env_remove("DOTSKILLS_HOOK_ENGINE");
        command.env("DOTSKILLS_HOME", home.join("dot")).env("HOME", home).env("USERPROFILE", home);
        command.output().unwrap()
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn script() -> String {
    fs::read_to_string(repo("scripts/cli.mjs")).unwrap()
}

/// 명령 표의 맨 바깥 항목만 쉼표로 나눈다. 주석은 버리고, 문자열과 괄호 안의 쉼표는 세지 않는다.
fn entries(table: &str) -> Vec<String> {
    let (mut entries, mut depth, mut quote) = (vec![String::new()], 0, None);
    let mut chars = table.chars().peekable();
    while let Some(c) = chars.next() {
        let mut keep = depth == 0;
        match (quote, c) {
            (Some(_), '\\') => {
                chars.next();
            }
            (Some(open), _) if c == open => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'' | '`') => quote = Some(c),
            (None, '/') if chars.peek() == Some(&'/') => {
                while chars.next_if(|next| *next != '\n').is_some() {}
                continue;
            }
            (None, '/') if chars.peek() == Some(&'*') => {
                let mut last = chars.next();
                while let Some(next) = chars.next() {
                    if last == Some('*') && next == '/' {
                        break;
                    }
                    last = Some(next);
                }
                continue;
            }
            (None, '(' | '[' | '{') => depth += 1,
            (None, ')' | ']' | '}') => {
                depth -= 1;
                keep = false;
            }
            (None, ',') if depth == 0 => {
                entries.push(String::new());
                continue;
            }
            (None, _) => {}
        }
        if keep {
            entries.last_mut().unwrap().push(c);
        }
    }
    entries.retain(|entry| !entry.trim().is_empty());
    entries
}

/// `scripts/cli.mjs` 의 명령 표에 적힌 이름. 처리기를 화살표·일반 함수·메서드 중 무엇으로 적었는지는 보지 않는다.
fn listed(source: &str) -> Vec<String> {
    let table = source.split_once("const COMMANDS = {").unwrap().1.split_once("\n};").unwrap().0;
    let name = |entry: String| {
        let entry = entry.trim();
        let key = entry.strip_prefix("async ").unwrap_or(entry).trim_start();
        let name: String = match key.chars().next() {
            Some(quote @ ('"' | '\'')) => key[1..].chars().take_while(|c| *c != quote).collect(),
            _ => key.chars().take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '$')).collect(),
        };
        // `...다른표` 나 `[계산한 이름]` 은 읽을 수 없다. 조용히 빠뜨리지 않고 실패한다.
        assert!(!name.is_empty(), "명령 이름을 읽을 수 없음: {entry}");
        name
    };
    entries(table).into_iter().map(name).collect()
}

#[test]
fn commands_are_listed_however_their_handler_is_written() {
    let source = script();
    let mut expected = listed(&source);
    expected.push("status".to_owned());
    for entry in [
        "status: () => import(\"./commands/status.mjs\").then((module) => module.status),",
        "status: () => Promise.resolve(status),",
        "status: load => load,",
        "status: function () { return import(\"./a, b.mjs\"); },",
        "status() {\n    return { nested: async () => 1, other: [1, 2] };\n  },",
        "async status() { return 1; },",
        "status: handlers.status,",
        "status,",
        "\"status\": async () => 1, // it's: async, 'quoted'",
        "'status': /* a: async, { */ () => 1",
    ] {
        let sample = source.replacen("\n};", &format!("\n  {entry}\n}};"), 1);
        assert_eq!(listed(&sample), expected, "{entry}");
    }
}

#[test]
fn every_script_command_is_forwarded_with_its_arguments() {
    let fake = tempfile::tempdir().unwrap();
    fs::create_dir_all(fake.path().join("scripts")).unwrap();
    fs::write(fake.path().join("scripts/cli.mjs"), "console.log('script', JSON.stringify(process.argv.slice(2))); process.exitCode = 7;\n").unwrap();
    let home = Home::new(fake.path());
    let names = listed(&script());
    assert!(names.len() > NATIVE.len() && NATIVE.iter().all(|name| names.iter().any(|item| item == name)), "{names:?}");
    let forwarded = names.iter().map(String::as_str).filter(|name| !NATIVE.contains(name)).chain(["--help", "-h", "help"]);
    for name in forwarded {
        let out = home.run(&[name, "--flag", "두 낱말"]);
        assert_eq!((out.status.code(), text(&out.stdout)), (Some(7), format!("script [\"{name}\",\"--flag\",\"두 낱말\"]\n")), "{name}: {}", text(&out.stderr));
    }
    // 엔진의 명령과 모르는 명령은 스크립트에 가지 않는다.
    for name in NATIVE.into_iter().chain(["--version", "hook", "db", "runtime", "context", "tmp-clean", "check", "apply", "guard", "project", "vendor", "review", "required-block", "alert-block", "active", "nope"]) {
        let args: &[&str] = if name == "--version" { &["--version"] } else { &[name, "--no-such-flag"] };
        assert!(!text(&home.run(args).stdout).starts_with("script "), "{name}");
    }
}

#[test]
fn commands_that_used_to_exit_2_run_the_real_scripts() {
    let home = Home::new(&repo(""));
    for (args, expected) in [
        (&["--help"][..], "dotskills <command>"),
        (&["guide", "check"], ""),
        (&["test-affected", "--explain"], "test-affected: "),
        (&["eval-gate", "--dry-run"], ""),
        (&["hook-mode"], "js"),
    ] {
        let out = home.run(args);
        assert_eq!(out.status.code(), Some(0), "{args:?}: {}{}", text(&out.stdout), text(&out.stderr));
        assert!(text(&out.stdout).starts_with(expected), "{args:?}: {}", text(&out.stdout));
    }
}
