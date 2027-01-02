//! 명령 하나가 파일·인덱스·커밋·위임 가운데 무엇을 바꾸는지.
//!
//! 표에 없는 프로그램은 검사하지 않는다. 인라인 코드는 무엇을 쓰는지 읽을 수 없으므로 범위를 모르는 쓰기로 본다.
use super::{
    input::Dispatch,
    shell::{is_name, nested, Dialect, Node, Simple, DYNAMIC},
    targets::{absolute, Plan, Unclear},
};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

/// 작업 지시는 첫 줄만 보므로 앞부분만 읽는다.
const BRIEF_BYTES: u64 = 64 * 1024;

pub(super) struct Runner<'a> {
    plan: &'a mut Plan,
    /// 모르면 없다. 그 뒤의 상대 경로는 어느 파일인지 알 수 없다.
    cwd: Option<PathBuf>,
    dialect: Dialect,
    depth: usize,
}

fn flag(word: &str) -> bool {
    word.len() > 1 && word.starts_with('-')
}

/// `-ne` 처럼 묶어 쓴 짧은 옵션에 `letter` 가 있는가.
fn short(word: &str, letter: char) -> bool {
    flag(word) && !word.starts_with("--") && word[1..].chars().take_while(char::is_ascii_alphabetic).any(|c| c == letter)
}

fn any(words: &[String], names: &[&str]) -> bool {
    words.iter().any(|word| names.contains(&word.as_str()))
}

/// 옵션의 값. `--name value` 와 `--name=value` 를 모두 읽는다.
fn option<'a>(words: &'a [String], names: &[&str]) -> Option<&'a str> {
    words.iter().enumerate().find_map(|(at, word)| {
        if names.contains(&word.as_str()) {
            return words.get(at + 1).map(String::as_str);
        }
        names.iter().filter(|name| name.starts_with("--")).find_map(|name| word.strip_prefix(name)?.strip_prefix('='))
    })
}

/// PowerShell 은 이름의 대소문자를 가리지 않는다.
fn parameter<'a>(words: &'a [String], names: &[&str]) -> Option<&'a str> {
    let at = words.iter().position(|word| names.iter().any(|name| word.eq_ignore_ascii_case(name)))?;
    words.get(at + 1).map(String::as_str)
}

fn positional(words: &[String]) -> Vec<&str> {
    let end = words.iter().position(|word| word == "--").unwrap_or(words.len());
    let (before, after) = words.split_at(end);
    before.iter().filter(|word| !flag(word) && !word.is_empty()).chain(after.iter().skip(1)).map(String::as_str).collect()
}

/// 경로와 확장자를 뗀 소문자 이름.
fn program(word: &str) -> String {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word).to_lowercase();
    [".exe", ".cmd", ".bat", ".ps1"].iter().find_map(|end| name.strip_suffix(end)).unwrap_or(&name).to_owned()
}

fn is_null_device(path: &str) -> bool {
    matches!(path.to_lowercase().as_str(), "/dev/null" | "/dev/stdout" | "/dev/stderr" | "/dev/tty" | "nul" | "$null")
}

impl<'a> Runner<'a> {
    pub(super) fn new(plan: &'a mut Plan, cwd: &Path, dialect: Dialect, depth: usize) -> Self {
        Self { plan, cwd: Some(cwd.to_owned()), dialect, depth }
    }

    pub(super) fn run(&mut self, nodes: &[Node]) {
        for node in nodes {
            match node {
                Node::Group(inner) => {
                    let cwd = self.cwd.clone();
                    self.run(inner);
                    self.cwd = cwd;
                }
                Node::Simple(simple) => self.simple(simple),
            }
        }
    }

    fn write(&mut self, path: &str) {
        if is_null_device(path) {
            return;
        }
        let rooted = path.starts_with(['/', '\\', '~']) || path.as_bytes().get(1) == Some(&b':');
        match &self.cwd {
            _ if path.contains(DYNAMIC) || path.is_empty() => self.plan.unclear(Unclear::Scope),
            Some(cwd) => self.plan.writes.push(absolute(cwd, path)),
            None if rooted => self.plan.writes.push(absolute(Path::new(""), path)),
            None => self.plan.unclear(Unclear::Scope),
        }
    }

    fn write_all<'b>(&mut self, paths: impl IntoIterator<Item = &'b str>) {
        paths.into_iter().for_each(|path| self.write(path));
    }

    fn enter(&mut self, dir: &str) {
        self.cwd = self.cwd.as_deref().filter(|_| !dir.contains(DYNAMIC) && dir != "-").map(|cwd| absolute(cwd, dir));
    }

    fn text(&mut self, code: &str, dialect: Option<Dialect>) {
        match &self.cwd {
            Some(cwd) if !code.contains(DYNAMIC) => nested(code, dialect, cwd, self.depth + 1, self.plan),
            _ => self.plan.unclear(Unclear::Scope),
        }
    }

    /// 다른 명령을 앞세운 명령(`sudo`, `env A=1`, `then`)에서 실제 명령만 남긴다.
    fn unwrapped<'b>(&self, mut words: &'b [String]) -> &'b [String] {
        const KEYWORDS: &[&str] = &["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"];
        const WRAPPERS: &[&str] = &["sudo", "env", "nohup", "command", "exec", "builtin", "nice", "timeout"];
        while let Some(first) = words.first() {
            let assigned = self.dialect == Dialect::Posix && first.split_once('=').is_some_and(|(name, _)| is_name(name));
            if assigned || KEYWORDS.contains(&first.as_str()) {
                words = &words[1..];
            } else if WRAPPERS.contains(&program(first).as_str()) {
                let rest = &words[1..];
                // 옵션과 시간(`timeout 5`)은 건너뛴다.
                let skip = rest.iter().take_while(|word| flag(word) || word.starts_with(|c: char| c.is_ascii_digit())).count();
                words = &rest[skip..];
            } else {
                break;
            }
        }
        words
    }

    fn simple(&mut self, command: &Simple) {
        let Simple { words, writes, stdin } = command;
        if words.first().is_some_and(|word| word == "[[") {
            return; // 안의 `>` 는 견주는 연산자다.
        }
        self.write_all(writes.iter().map(String::as_str));
        let mut words = self.unwrapped(words);
        if self.dialect == Dialect::PowerShell && words.first().is_some_and(|word| word.starts_with('$')) {
            // `$x = 명령`
            words = words.iter().position(|word| word == "=").map_or(&[], |at| &words[at + 1..]);
        }
        let Some((first, args)) = words.split_first() else { return };
        if words.iter().any(|word| writes_through_dotnet(word)) {
            return self.plan.unclear(Unclear::Scope);
        }
        let name = program(first);
        match name.as_str() {
            "cd" | "chdir" | "pushd" | "set-location" | "push-location" | "sl" => {
                let dir = parameter(args, &["-Path", "-LiteralPath"]).or_else(|| positional(args).first().copied());
                self.enter(dir.unwrap_or("~"));
            }
            "popd" | "pop-location" => self.cwd = None,
            // 복구 명령이 스스로 막히지 않게 허브 명령은 보지 않는다. 출력 파일은 위에서 셌다.
            "dotskills" => {}
            "orca" | "orca-dev" => self.orca(args),
            "git" => self.git(args),
            "rm" | "del" | "erase" | "unlink" | "rmdir" | "rd" | "ri" | "remove-item" | "touch" | "tee" | "truncate" | "set-content"
            | "add-content" | "out-file" | "clear-content" | "tee-object" | "new-item" | "sc" | "ac" | "ni" | "clc" => self.files(&name, args),
            "mv" | "move" | "move-item" | "mi" | "ren" | "rename-item" | "rni" | "cp" | "copy" | "copy-item" | "cpi" | "ln" | "install"
            | "rsync" => self.copies(&name, args),
            "sed" | "gsed" if args.iter().any(|word| short(word, 'i') || word.starts_with("--in-place")) => {
                // `-e 코드` 의 코드는 파일이 아니다. 따로 적지 않았으면 첫 번째 낱말이 코드다.
                let script = |word: &String| matches!(word.as_str(), "-e" | "-f" | "--expression" | "--file");
                let rest: Vec<String> =
                    args.iter().enumerate().filter(|(at, _)| *at == 0 || !script(&args[at - 1])).map(|(_, word)| word.clone()).collect();
                let scripted = args.iter().any(|word| script(word) || word.starts_with("--expression=") || word.starts_with("--file="));
                self.write_all(positional(&rest).into_iter().skip(usize::from(!scripted)));
            }
            "perl" if args.iter().any(|word| short(word, 'i')) => {
                // `-e` 의 코드는 첫 번째 낱말이다.
                self.write_all(positional(args).into_iter().skip(1));
            }
            "awk" | "gawk" if option(args, &["-i", "--include"]) == Some("inplace") => self.write_all(positional(args).into_iter().skip(2)),
            "dd" => self.write_all(args.iter().filter_map(|word| word.strip_prefix("of="))),
            "curl" => self.write_all(option(args, &["-o", "--output"])),
            "wget" => self.write_all(option(args, &["-O", "--output-document"]).filter(|file| *file != "-")),
            "invoke-webrequest" | "iwr" | "invoke-restmethod" | "irm" => self.write_all(parameter(args, &["-OutFile"])),
            "patch" => self.plan.unclear(Unclear::Scope),
            "find" => self.find(args),
            "xargs" | "parallel" => {
                let skip = args.iter().take_while(|word| flag(word) || word.chars().all(|c| c.is_ascii_digit())).count();
                self.each(&args[skip..]);
            }
            "bash" | "sh" | "zsh" | "dash" | "ksh" => self.posix_shell(args, stdin.as_deref()),
            "pwsh" | "powershell" => self.power_shell(args, stdin.as_deref()),
            "cmd" => match args.iter().position(|word| word.eq_ignore_ascii_case("/c") || word.eq_ignore_ascii_case("/k")) {
                Some(at) => self.text(&args[at + 1..].join(" "), Some(Dialect::PowerShell)),
                None if stdin.is_some() => self.plan.unclear(Unclear::Scope),
                None => {}
            },
            "eval" => self.text(&args.join(" "), Some(Dialect::Posix)),
            "iex" | "invoke-expression" => self.text(&args.join(" "), Some(Dialect::PowerShell)),
            "node" | "deno" | "bun" | "python" | "python3" | "py" | "ruby" | "perl" | "php" | "lua" | "osascript" | "tsx"
                if inline(&name, args, stdin.is_some()) =>
            {
                self.plan.unclear(Unclear::Scope);
            }
            _ => {}
        }
    }

    /// 인자로 받은 명령을 여러 파일에 돌린다. 바꾸는 명령이면 어느 파일인지 알 수 없다.
    fn each(&mut self, words: &[String]) {
        let mut inner = Plan::default();
        let cwd = self.cwd.clone().unwrap_or_default();
        // 받을 파일의 자리에 모르는 값을 넣어 본다.
        let words = words.iter().cloned().chain([DYNAMIC.to_string()]).collect();
        Runner { plan: &mut inner, cwd: Some(cwd), dialect: self.dialect, depth: self.depth }.simple(&Simple { words, ..Simple::default() });
        if !inner.is_empty() {
            self.plan.unclear(Unclear::Scope);
        }
    }

    fn find(&mut self, args: &[String]) {
        if let Some(at) = args.iter().position(|word| matches!(word.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir")) {
            self.each(&args[at + 1..]);
        }
        if any(args, &["-delete"]) {
            let roots: Vec<&str> = args.iter().map(String::as_str).take_while(|word| !flag(word) && *word != "(" && *word != "!").collect();
            self.write_all(if roots.is_empty() { vec!["."] } else { roots });
        }
    }

    fn files(&mut self, name: &str, args: &[String]) {
        let named = parameter(args, &["-LiteralPath", "-Path", "-FilePath"]);
        let files = match named {
            Some(file) => file.split(',').collect(),
            // 첫 번째 낱말만 파일이고 나머지는 내용이다.
            None if matches!(name, "set-content" | "add-content" | "out-file" | "tee-object" | "new-item" | "sc" | "ac" | "ni") => {
                positional(args).into_iter().take(1).collect()
            }
            None => positional(args),
        };
        if files.is_empty() && name != "tee" {
            return;
        }
        self.write_all(files.into_iter().map(str::trim));
    }

    fn copies(&mut self, name: &str, args: &[String]) {
        let into = option(args, &["-t", "--target-directory"]);
        let named = (parameter(args, &["-LiteralPath", "-Path"]), parameter(args, &["-Destination", "-NewName"]));
        let mut files = positional(args);
        let (sources, dest) = match named {
            (Some(source), Some(dest)) => (vec![source], dest),
            (None, Some(dest)) => (files.into_iter().filter(|file| *file != dest).collect(), dest),
            (Some(source), None) => match files.into_iter().find(|file| *file != source) {
                Some(dest) => (vec![source], dest),
                None => return,
            },
            (None, None) => match into {
                Some(dir) => (files.into_iter().filter(|file| *file != dir).collect(), dir),
                None => match files.pop() {
                    Some(dest) if !files.is_empty() => (files, dest),
                    _ => return,
                },
            },
        };
        let moves = matches!(name, "mv" | "move" | "move-item" | "mi" | "ren" | "rename-item" | "rni");
        let renames = matches!(name, "ren" | "rename-item" | "rni");
        let folder = into.is_some() || self.cwd.as_deref().is_some_and(|cwd| !dest.contains(DYNAMIC) && absolute(cwd, dest).is_dir());
        for source in &sources {
            let (dir, base) = source.rsplit_once(['/', '\\']).unwrap_or(("", source));
            if folder && !base.is_empty() {
                self.write(&format!("{}/{base}", dest.trim_end_matches(['/', '\\'])));
            } else if renames && !dir.is_empty() {
                self.write(&format!("{dir}/{dest}"));
            } else {
                self.write(dest);
            }
            if moves {
                self.write(source);
            }
        }
    }

    fn posix_shell(&mut self, args: &[String], stdin: Option<&str>) {
        let skip = args.iter().take_while(|word| flag(word) && !short(word, 'c')).count();
        match (args.get(skip), stdin) {
            (Some(word), _) if short(word, 'c') => match args.get(skip + 1) {
                Some(code) => self.text(code, Some(Dialect::Posix)),
                None => self.plan.unclear(Unclear::Scope),
            },
            (Some(_), _) | (None, None) => {}
            (None, Some(code)) => self.text(code, Some(Dialect::Posix)),
        }
    }

    fn power_shell(&mut self, args: &[String], stdin: Option<&str>) {
        let is = |word: &str, name: &str| flag(word) && word.len() > 1 && name.starts_with(&word.to_lowercase());
        if args.iter().any(|word| word.to_lowercase().starts_with("-e") && !is(word, "-executionpolicy") || word.eq_ignore_ascii_case("-ec")) {
            return self.plan.unclear(Unclear::Scope); // -EncodedCommand
        }
        if args.iter().any(|word| is(word, "-file")) {
            return;
        }
        let code = match args.iter().position(|word| is(word, "-command")) {
            Some(at) => args[at + 1..].join(" "),
            None => positional(args).join(" "),
        };
        match (code.as_str(), stdin) {
            ("" | "-", Some(code)) => self.text(code, Some(Dialect::PowerShell)),
            ("" | "-", None) => {}
            (code, _) => self.text(code, Some(Dialect::PowerShell)),
        }
    }

    fn orca(&mut self, args: &[String]) {
        if args.first().map(String::as_str) != Some("orchestration") || args.get(1).map(String::as_str) != Some("worker-start") {
            return;
        }
        if any(args, &["--help", "-h"]) {
            return;
        }
        let brief = match (option(args, &["--spec"]), option(args, &["--spec-file"])) {
            (Some(text), _) => text.to_owned(),
            (None, Some(file)) => self.cwd.as_deref().and_then(|cwd| head(&absolute(cwd, file))).unwrap_or_default(),
            // 이미 만든 과제는 지시를 볼 수 없으므로 제목으로 본다.
            (None, None) => option(args, &["--task-title"]).unwrap_or_default().to_owned(),
        };
        self.plan.dispatches.push(Dispatch { ticket: None, brief });
    }

    fn git(&mut self, args: &[String]) {
        let before = self.cwd.clone();
        let mut at = 0;
        while let Some(word) = args.get(at).filter(|word| flag(word)) {
            match word.as_str() {
                "-C" => self.enter(args.get(at + 1).map_or("", String::as_str)),
                "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--exec-path" => {}
                _ => {
                    at += 1;
                    continue;
                }
            }
            at += 2;
        }
        if let Some((command, rest)) = args.get(at..).and_then(<[String]>::split_first) {
            self.git_command(command, rest);
        }
        self.cwd = before;
    }

    fn git_command(&mut self, command: &str, args: &[String]) {
        let first = args.first().map(String::as_str);
        match command {
            "commit" if any(args, &["--dry-run", "--help", "-h"]) => {}
            "commit" => match &self.cwd {
                Some(cwd) => self.plan.commits.push(cwd.clone()),
                None => self.plan.unclear(Unclear::Scope),
            },
            "diff" | "log" | "show" | "format-patch" => self.write_all(option(args, &["--output", "--output-directory"])),
            "add" | "stage" | "rm" | "mv" | "restore" => {
                let source = option(args, &["-s", "--source"]);
                let paths: Vec<_> = positional(args).into_iter().filter(|path| Some(*path) != source).collect();
                if any(args, &["--dry-run", "-n"]) {
                } else if paths.is_empty() || paths.contains(&".") {
                    self.tree();
                } else {
                    self.write_all(paths);
                }
            }
            "checkout" | "reset" => match args.iter().position(|word| word == "--") {
                Some(at) => self.write_all(args[at + 1..].iter().map(String::as_str)),
                None => self.tree(),
            },
            "apply" if any(args, &["--check", "--stat", "--numstat", "--summary"]) => {}
            "stash" if matches!(first, Some("list" | "show")) => {}
            "submodule" if matches!(first, None | Some("status" | "summary")) => {}
            "apply" | "stash" | "submodule" | "am" | "clean" | "merge" | "rebase" | "cherry-pick" | "revert" | "pull" | "switch" | "update-index"
            | "read-tree" | "checkout-index" | "sparse-checkout" | "bisect" => self.tree(),
            _ => {}
        }
    }

    /// 작업본을 통째로 바꾸는 git 명령. 다른 폴더의 저장소면 그 폴더를 쓰는 것으로 본다.
    fn tree(&mut self) {
        match &self.cwd {
            Some(cwd) => self.plan.trees.push(cwd.clone()),
            None => self.plan.unclear(Unclear::Scope),
        }
    }
}

fn head(file: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    fs::File::open(file).ok()?.take(BRIEF_BYTES).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// `[IO.File]::WriteAllText(…)` 처럼 .NET 으로 파일을 쓰는 낱말.
fn writes_through_dotnet(word: &str) -> bool {
    let Some((_, method)) = word.split_once("]::") else { return false };
    let method = method.to_lowercase();
    ["write", "append", "delete", "move", "copy", "create", "replace", "open"].iter().any(|verb| method.starts_with(verb))
}

/// 코드를 인자나 표준 입력으로 받는가. 스크립트 파일을 주면 아니다.
fn inline(name: &str, args: &[String], fed: bool) -> bool {
    let letters = match name {
        "node" | "tsx" | "bun" => "ep",
        "python" | "python3" | "py" => "c",
        "perl" => "eE",
        "php" => "r",
        _ => "e",
    };
    let first = args.iter().position(|word| !flag(word)).unwrap_or(args.len());
    let code = |word: &String| matches!(word.as_str(), "--eval" | "--print") || letters.chars().any(|letter| short(word, letter));
    let long = |word: &str| word.starts_with("--eval=") || word.starts_with("--print=");
    args[..first].iter().any(|word| code(word) || long(word))
        || (name == "deno" && args.first().is_some_and(|word| word == "eval"))
        // `-` 는 표준 입력을 코드로 읽으라는 뜻이다.
        || args.get(first).is_some_and(|word| word == "-")
        || (fed && first == args.len() && !any(args, &["--version", "-v", "-V", "--help"]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::workflow::shell::read;

    fn plan(command: &str, dialect: Option<Dialect>) -> Plan {
        let mut plan = Plan::default();
        read(command, dialect, &base(), &mut plan);
        plan
    }

    fn base() -> PathBuf {
        absolute(Path::new(if cfg!(windows) { "C:/" } else { "/" }), "work")
    }

    fn writes(command: &str, dialect: Dialect) -> Vec<String> {
        let plan = plan(command, Some(dialect));
        assert_eq!(plan.unclear, None, "{command}");
        plan.writes.iter().map(|path| path.strip_prefix(base()).unwrap_or(path).to_string_lossy().replace('\\', "/")).collect()
    }

    #[test]
    fn reading_changes_nothing() {
        for command in [
            "git status && git diff --stat | head -5", "git log --oneline -3; git show HEAD", "ls -la 2>/dev/null", "rg 'a > b' src",
            "echo \"rm -rf x > y\"", "dotskills hub checkpoint --issue HUB-1 --auto", "/opt/bin/dotskills hub issue list 2>&1 | cat",
            "find . -name '*.rs' -exec grep -l x {} +", "cat <<'EOF'\nrm -rf a\nEOF", "git stash list", "sed -n 1,5p a.rs", "for f in a b; do echo $f; done",
            "[[ $a > b ]] && echo yes", "echo $((1 > 0))", "cargo test --locked", "node scripts/x.mjs -e", "git apply --check p.diff", "# rm a", "bash -c 'git status'",
            "case x in rm) echo a;; esac", "git add -n .", "node --version | cat", "curl -s http://127.0.0.1/x", "git commit --dry-run",
        ] {
            assert!(plan(command, Some(Dialect::Posix)).is_empty(), "{command}: {:?}", plan(command, Some(Dialect::Posix)));
        }
        for command in ["Get-Content a.txt | Select-Object -First 3", "git status; if ($?) { git diff }", "dotskills hub issue list 2>$null", "& 'C:\\x\\dotskills.exe' hub brief"] {
            assert!(plan(command, Some(Dialect::PowerShell)).is_empty(), "{command}");
        }
    }

    #[test]
    fn writes_name_their_files() {
        for (command, files) in [
            ("echo a > out.txt", &["out.txt"][..]),
            ("echo a >> 'a b.txt' 2>&1", &["a b.txt"]),
            ("make &> log", &["log"]),
            ("cat > f.rs <<'EOF'\nlet a = \"x > y\";\nEOF\necho done", &["f.rs"]),
            ("cd src && rm -rf a.rs ./b.rs", &["src/a.rs", "src/b.rs"]),
            ("(cd src; touch a); touch b", &["src/a", "b"]),
            ("mv a.rs b.rs", &["b.rs", "a.rs"]),
            ("cp -r a b", &["b"]),
            ("cp a b /tmp/../work/c -t d", &["d/a", "d/b", "d/c"]),
            ("sed -i 's/a/b/' x.rs y.rs", &["x.rs", "y.rs"]),
            ("sed -i.bak -e s/a/b/ x.rs", &["x.rs"]),
            ("perl -pi -e s/a/b/ x.rs", &["x.rs"]),
            ("echo x | tee -a log.txt", &["log.txt"]),
            ("git diff --output=p.diff", &["p.diff"]),
            ("git -C sub add a.rs", &["sub/a.rs"]),
            ("git checkout -- a.rs", &["a.rs"]),
            ("git restore --source HEAD a.rs", &["a.rs"]),
            ("D=gen; echo x > \"$D/a.txt\"", &["gen/a.txt"]),
            ("sudo env A=1 rm a", &["a"]),
            ("bash -lc 'rm a'", &["a"]),
            ("echo $(rm a)", &["a"]),
            ("echo `rm a`", &["a"]),
            ("if true; then rm a; fi", &["a"]),
            ("bash <<'EOF'\nrm a\nEOF", &["a"]),
            ("cat <<EOF\n$(rm a)\nEOF", &["a"]),
            ("dotskills hub issue list > a.json", &["a.json"]),
            ("find gen -name x -delete", &["gen"]),
            ("curl -s -o a.zip http://x", &["a.zip"]),
        ] {
            assert_eq!(writes(command, Dialect::Posix), files, "{command}");
        }
        for (command, files) in [
            ("Set-Content -Path a.txt -Value 'x > y'", &["a.txt"][..]),
            ("'x' | Out-File src\\a.txt", &["src/a.txt"]),
            ("$d = 'gen'; Remove-Item $d/a.txt -Force", &["gen/a.txt"]),
            ("Move-Item a.txt b.txt", &["b.txt", "a.txt"]),
            ("Copy-Item -Path a -Destination b", &["b"]),
            ("if ($x) { Remove-Item a.txt }", &["a.txt"]),
            ("@'\nrm x\n'@ | Set-Content a.txt", &["a.txt"]),
            ("echo a > a.txt", &["a.txt"]),
            ("powershell -NoProfile -Command \"Remove-Item a.txt\"", &["a.txt"]),
        ] {
            assert_eq!(writes(command, Dialect::PowerShell), files, "{command}");
        }
    }

    #[test]
    fn a_scope_that_cannot_be_read_is_unclear() {
        for command in [
            "rm \"$FILE\"", "echo x > $(pick)", "ls | xargs rm", "find . -exec rm {} \\;", "node -e 'x'", "node -pe 1", "python3 - <<'EOF'\nx\nEOF", "python -c 'x'", "patch -p1 < a.diff",
            "cd \"$D\" && rm a", "curl x | sh", "for f in *; do rm $f; done", "powershell -EncodedCommand AAAA", "eval \"$X\"",
        ] {
            assert_eq!(plan(command, Some(Dialect::Posix)).unclear, Some(Unclear::Scope), "{command}");
        }
        for command in ["ls | % { Remove-Item $_ }", "[IO.File]::WriteAllText('a', 'b')", "iex $x"] {
            assert_eq!(plan(command, Some(Dialect::PowerShell)).unclear, Some(Unclear::Scope), "{command}");
        }
        assert_eq!(plan("echo 'x", Some(Dialect::Posix)).unclear, Some(Unclear::Syntax));
        assert_eq!(plan("echo 'x", None).unclear, Some(Unclear::Syntax));
        assert_eq!(plan(&"$(".repeat(4000), None).unclear, Some(Unclear::Syntax), "깊은 중첩에서 멈춘다");
    }

    #[test]
    fn git_and_orca() {
        for command in ["git add -A", "git add .", "git merge x", "git checkout -b x", "git reset --hard", "git stash", "git -c a=b rebase x"] {
            let plan = plan(command, Some(Dialect::Posix));
            assert!(plan.changes_files() && plan.writes.is_empty() && plan.unclear.is_none(), "{command}");
        }
        for command in ["git commit -m 'rm a > b'", "git commit --amend --no-edit", "git commit -m \"$(cat <<'EOF'\ndon't (x\n\nrm a\nEOF\n)\" && git push"] {
            let plan = plan(command, Some(Dialect::Posix));
            assert!(plan.commits.len() == 1 && !plan.changes_files(), "{command}: {plan:?}");
        }
        let brief = |command: &str| plan(command, Some(Dialect::Posix)).dispatches[0].brief.clone();
        assert_eq!(brief("orca orchestration worker-start --agent claude --spec 'HUB-5 do it'"), "HUB-5 do it");
        assert_eq!(brief("orca orchestration worker-start --spec \"$(cat <<'EOF'\nHUB-5 do it\nEOF\n)\""), "HUB-5 do it");
        assert_eq!(brief("orca orchestration worker-start --task task_1 --task-title 'HUB-7 fix'"), "HUB-7 fix");
        assert!(brief("orca orchestration worker-start --spec \"$X\"").contains(DYNAMIC));
        assert!(plan("orca orchestration task-list", Some(Dialect::Posix)).is_empty());
    }
}
