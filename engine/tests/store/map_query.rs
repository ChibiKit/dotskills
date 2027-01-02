//! Check public declarations against real sources through the compiled CLI.
use std::{fs, path::Path, process::Command};

#[test]
fn repository_symbols_and_empty_results() {
    let cases = [
        ("scripts/worktree-safety.mjs", "judgeWorktrees"),
        ("scripts/worktree-safety.mjs", "removeJudgedWorktree"),
        ("plugins/project-journal/scripts/journal.mjs", "readJournal"),
        ("plugins/project-journal/scripts/checklist.mjs", "urgencyOf"),
        (
            "plugins/gortex/hooks-handlers/on-pretool.mjs",
            "evaluatePreTool",
        ),
        ("scripts/lib/privacy-scan.mjs", "createScanner"),
        (
            "scripts/lib/context-mode-install.mjs",
            "installContextModeHooks",
        ),
        ("engine/src/db/skillmd.rs", "parse_skill_md"),
    ];
    let tmp = tempfile::tempdir().unwrap();
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    for (file, _) in cases {
        let target = tmp.path().join(file);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::copy(repo.join(file), target).unwrap();
    }
    let map = |args: &[&str]| {
        let out = Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .current_dir(tmp.path())
            .arg("map")
            .args(args)
            .args(["--db", "map.sqlite"])
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        out
    };
    map(&["index"]);
    let plain = map(&["query", "createScanner"]).stdout;
    let guided = || map(&["query", "createScanner", "--with-guide"]).stdout;
    assert_eq!(guided(), plain);
    fs::write(tmp.path().join("GUIDE.md"), "private body").unwrap();
    let expected = [plain.as_slice(), b"Guide: GUIDE.md\n"].concat();
    assert_eq!(guided(), expected);
    assert!(expected.len() <= 512);
    let js = Command::new("node")
        .current_dir(tmp.path())
        .env("DOTSKILLS_ENGINE", env!("CARGO_BIN_EXE_dotskills"))
        .arg(repo.join("scripts/cli.mjs"))
        .args(["map", "query", "createScanner", "--with-guide", "--db", "map.sqlite"])
        .output()
        .unwrap();
    assert!(js.status.success(), "{js:?}");
    assert_eq!(js.stdout, expected);
    assert_eq!(
        map(&["query", "createScanner", "--json", "--with-guide"]).stdout,
        map(&["query", "createScanner", "--json"]).stdout
    );
    for (file, symbol) in cases {
        let out = map(&["query", symbol]);
        let text = String::from_utf8(out.stdout).unwrap();
        assert!(
            text.starts_with(file) && text.contains(symbol),
            "{symbol}: {text}"
        );
    }
    let empty = map(&["query", "noSuchMapSymbol", "--with-guide"]);
    assert!(empty.stdout.is_empty());
    assert!(String::from_utf8(empty.stderr)
        .unwrap()
        .contains("no results"));
}

/// 같은 트리를 JS 검사기와 엔진에 넣고 종료 코드와 출력을 견준다.
#[test]
fn check_agrees_with_the_js_checker() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let script = repo.join("plugins/modular-build/scripts/module-map.mjs");
    let check = |root: &Path, args: &[&str]| -> (i32, String) {
        let run = |mut command: Command| {
            let out = command.arg("check").args(args).arg("--root").arg(root).output().unwrap();
            let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            (out.status.code().unwrap(), text)
        };
        let mut ours = Command::new(env!("CARGO_BIN_EXE_dotskills"));
        ours.arg("map");
        let mut theirs = Command::new("node");
        theirs.arg(&script);
        let (ours, theirs) = (run(ours), run(theirs));
        assert_eq!(ours, theirs, "{} {args:?}", root.display());
        ours
    };
    // 이 저장소에서는 두 쪽이 같은지만 본다. 지도가 맞는지는 module-map check 가 따로 본다.
    check(repo, &["--recursive"]);
    check(repo, &["--recursive", "--strict"]);
    check(repo, &[]);

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let write = |file: &str, text: &str| {
        let file = root.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    };
    let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(root).output().unwrap().status.success());
    let drift = |args: &[&str], words: &[&str]| {
        let (code, text) = check(root, args);
        assert_eq!(code, 1, "{text}");
        for word in words {
            assert!(text.contains(word), "{word}: {text}");
        }
    };
    const BOTH: &[&str] = &["--recursive"];
    drift(BOTH, &["missing root map"]);
    drift(&[], &["MODULE_MAP.md 없음"]);
    write("sub/a.js", "'use strict';\n// Read entries");
    write("sub/b.py", "\"\"\"Write entries\"\"\"");
    write("MODULE_MAP.md", "[sub](sub/MODULE_MAP.md)\n### `sub`\n- 파일: `a.js`, `b.py`");
    write("sub/MODULE_MAP.md", "[bad](../gone/MODULE_MAP.md)\n### `.`\n- 파일: `a.js`, `ghost.js`\n- 의도: `a.js` Old\n- 의도: `no.js` X\n### `../up`\n### `/abs`\nTODO");
    assert_eq!(check(root, &[]).0, 0);
    drift(BOTH, &["ghost.js", "b.py", "broken link ../gone/MODULE_MAP.md", "source = Read entries", "missing entry no.js", "invalid directory ../up"]);
    write("sub/MODULE_MAP.md", "[root](../MODULE_MAP.md)\n### `.`\n- 파일: `a.js`, `b.py`\n- 의도: `a.js` Read entries");
    assert_eq!(check(root, BOTH).0, 0);
    // 하위 지도에 맡긴 폴더는 위 지도에 다시 적지 않아도 된다.
    write("MODULE_MAP.md", "[sub](sub/MODULE_MAP.md)");
    assert_eq!(check(root, BOTH).0, 0);
    drift(&[], &["sub/a.js"]);
    git(&["init", "-q"]);
    git(&["add", "."]);
    write("sub/untracked.js", "// Newly added source");
    drift(BOTH, &["untracked.js"]);
    fs::remove_file(root.join("sub/untracked.js")).unwrap();
    // 링크는 제목·참조를 알아보고, 코드와 저장소가 무시하는 폴더는 보지 않는다.
    write(".gitignore", "thirdparty/\n");
    write("thirdparty/MODULE_MAP.md", "# Ignored");
    write("MODULE_MAP.md", "[x](title/MODULE_MAP.md \"title\") [y](<sub/MODULE_MAP.md>)\n[x]: ref/MODULE_MAP.md\n`[x](inline/MODULE_MAP.md)` ``a`[x](in2/MODULE_MAP.md)`` [u](https://x/MODULE_MAP.md)\n~~~\n[x](fence/MODULE_MAP.md)\n~~~\n");
    drift(BOTH, &["title/MODULE_MAP.md", "ref/MODULE_MAP.md"]);
    write("MODULE_MAP.md", "# Orphan");
    drift(BOTH, &["missing link from root"]);
    // 깊은 모듈, 설정의 상한·제외·분류, 미분류 파일.
    write("MODULE_MAP.md", "[sub](sub/MODULE_MAP.md)\n### `web/**`\n- 파일: `a/x.ts`, `y.ts`(메모)\n### `gone`");
    write("web/a/x.ts", &"x\n".repeat(12));
    write("web/y.ts", &"y\n".repeat(6));
    write("legacy/deep/z.ts", "z");
    write("odd.zzz", "글");
    write(".modular-build.json", r#"{"soft": 5, "hard": 10, "ignore": ["legacy/**"]}"#);
    git(&["add", "."]);
    drift(BOTH, &["사라진 디렉터리", "hard(10줄) 초과"]);
    drift(&[], &["미분류 1건"]);
    write("MODULE_MAP.md", "[sub](sub/MODULE_MAP.md)\n### `web/**`\n- 파일: `a/x.ts`, `y.ts`");
    assert_eq!(check(root, BOTH).0, 0);
    drift(&["--recursive", "--strict"], &["미분류 1건"]);
    write(".modular-build.json", r#"{"ext": [".zzz"]}"#);
    drift(BOTH, &["odd.zzz"]);
    write(".modular-build.json", r#"{"ext": 3}"#);
    drift(BOTH, &["ext는 문자열 배열"]);

    // 저장소 밖에서는 폴더를 직접 돈다. 파일시스템이 주는 순서와 관계없이 같은 순서로 적는다.
    let plain = tempfile::tempdir().unwrap();
    let dirs = ["a", "B", "_c", "\u{10000}", "\u{ffe6}"];
    for dir in dirs {
        let dir = plain.path().join(dir);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("x.js"), "// X").unwrap();
        fs::write(dir.join("MODULE_MAP.md"), "### `.`\n- 파일: `x.js`").unwrap();
    }
    fs::write(plain.path().join("MODULE_MAP.md"), dirs.map(|dir| format!("[{dir}]({dir}/MODULE_MAP.md)")).join("\n")).unwrap();
    let (_, text) = check(plain.path(), BOTH);
    let order: Vec<&str> = text.lines().filter_map(|line| line.strip_prefix("지도: ")?.split_once("MODULE_MAP.md")).map(|(dir, _)| dir.trim_end_matches(['/', '\\'])).collect();
    assert_eq!(order, ["B", "", "_c", "a", "\u{10000}", "\u{ffe6}"], "{text}");
}

/// 잘못 적은 옵션을 묵살하면 다른 폴더를 검사하고 성공으로 끝난다. 두 쪽 모두 같은 글과 종료 코드 2 로 거절한다.
#[test]
fn check_rejects_the_same_options_as_the_js_checker() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let (clean, drifted) = (tmp.path().join("clean"), tmp.path().join("drifted"));
    for dir in [&clean, &drifted] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("a.js"), "// A").unwrap();
    }
    fs::write(clean.join("MODULE_MAP.md"), "### `.`\n- 파일: `a.js`").unwrap();
    fs::write(drifted.join("MODULE_MAP.md"), "# Empty").unwrap();
    let both = |args: &[&str]| {
        let run = |command: &mut Command| {
            let out = command.arg("check").args(args).current_dir(&clean).output().unwrap();
            let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
            (out.status.code().unwrap(), text(&out.stdout), text(&out.stderr))
        };
        let ours = run(Command::new(env!("CARGO_BIN_EXE_dotskills")).arg("map"));
        let theirs = run(Command::new("node").arg(repo.join("plugins/modular-build/scripts/module-map.mjs")));
        assert_eq!(ours, theirs, "{args:?}");
        ours
    };
    assert_eq!(both(&[]).0, 0);
    assert_eq!(both(&["--root", "../drifted"]).0, 1);
    for (args, word) in [
        (&["--root=../drifted"][..], "--root=../drifted"),
        (&["--strict=true"], "--strict=true"),
        (&["--strcit"], "--strcit"),
        (&["--recursive", "extra"], "extra"),
        (&["--help"], "--help"),
        (&["--root"], "--root"),
        (&["--root", ""], "--root"),
        (&["--root", "--strict"], "--root"),
        (&["--root", ".", "--root", "../drifted"], "--root"),
        (&["--root", "../drifted", "--root", "."], "--root"),
        (&["--root", ".", "--strict", "--root", "."], "--root"),
    ] {
        let (code, out, err) = both(args);
        assert_eq!((code, out.as_str()), (2, ""), "{args:?}: {err}");
        assert!(err.contains(word) && err.contains("사용법: map check"), "{args:?}: {err}");
    }
}

/// 색인과 검색도 값을 받는 옵션을 두 번 받지 않고, 잘못된 개수는 사용법 오류다.
#[test]
fn index_and_query_reject_repeated_or_invalid_values() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(tmp.path().join("a.rs"), "pub fn lookup() {}").unwrap();
    for (args, code) in [
        (&["index", "--db", "a.sqlite"][..], 0),
        (&["query", "lookup", "--db", "a.sqlite", "--limit", "1", "--root", "."], 0),
        (&["index", "--db", "a.sqlite", "--root", ".", "--root", "."], 2),
        (&["index", "--db", "a.sqlite", "--db", "b.sqlite"], 2),
        (&["query", "lookup", "--db", "a.sqlite", "--limit", "1", "--limit", "2"], 2),
        (&["query", "lookup", "--db", "a.sqlite", "--limit", "1", "--limit", "x"], 2),
        (&["query", "lookup", "--db", "a.sqlite", "--limit", "x"], 2),
        (&["query", "lookup", "--db", "a.sqlite", "--limit", "-1"], 2),
        (&["query", "lookup", "--db", "a.sqlite", "--limit", "0"], 2),
    ] {
        let out = Command::new(env!("CARGO_BIN_EXE_dotskills")).arg("map").args(args).current_dir(tmp.path()).output().unwrap();
        assert_eq!(out.status.code(), Some(code), "{args:?}: {out:?}");
    }
    assert!(!tmp.path().join("b.sqlite").exists());
}

/// `src` 아래의 vendor 는 프로젝트의 모듈이고, 그 밖의 vendor 는 받아 온 의존성이다.
#[test]
fn check_reads_vendor_modules_below_src() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    for dir in ["vendor/lib/src/vendor", "app/vendor", "app/src/vendor", "src/a/vendor", "src/node_modules/b/vendor"] {
        fs::create_dir_all(tmp.path().join(dir)).unwrap();
        fs::write(tmp.path().join(dir).join("x.js"), "// X").unwrap();
    }
    fs::write(tmp.path().join("MODULE_MAP.md"), "# Empty").unwrap();
    for mut command in [Command::new(env!("CARGO_BIN_EXE_dotskills")), Command::new("node")] {
        if command.get_program() == "node" {
            command.arg(repo.join("plugins/modular-build/scripts/module-map.mjs"));
        } else {
            command.arg("map");
        }
        let out = command.args(["check", "--root"]).arg(tmp.path()).output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let found: Vec<&str> = text.lines().map(str::trim).filter(|line| line.ends_with("x.js")).collect();
        assert_eq!(found, ["app/src/vendor/x.js", "src/a/vendor/x.js"], "{command:?}: {text}");
    }
}

#[test]
fn check_rejects_unknown_arguments_and_broken_settings() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(tmp.path().join(".modular-build.json"), "{").unwrap();
    for args in [&["--recursive"][..], &["--nope"], &["--root"]] {
        let out = Command::new(env!("CARGO_BIN_EXE_dotskills")).args(["map", "check"]).args(args).current_dir(tmp.path()).output().unwrap();
        assert_eq!(out.status.code(), Some(2), "{args:?}");
    }
}
