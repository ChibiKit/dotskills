//! 어느 훅을 지울지 고르는 판정 표.
use super::*;

pub(super) fn territory_cases(env: &Env) -> Vec<(String, Vec<String>, bool, &'static str)> {
    // (command, args, 제거되는가, 이름)
    let h = fwd_path(&fake_home());
    let hb = env.home.clone();
    let ms = msys(&fake_home());
    let hu = h.to_uppercase();
    let c = |cmd: String, removed: bool, name: &'static str| (cmd, Vec::<String>::new(), removed, name);
    let a = |cmd: &str, args: Vec<String>, removed: bool, name: &'static str| (cmd.to_owned(), args, removed, name);
    let mut v: Vec<(String, Vec<String>, bool, &'static str)> = vec![
        // ---- 원본 ds11b `hook_territory_rules` 28건 (keep → removed=false) ----
        c(format!("node \"{h}/.claude/hooks/github-rate-hook.js\""), false, "orig: base hook"),
        c(format!("node \"{h}/.claude/hooks/not-github-rate-hook.js\""), true, "orig: not-prefix stem"),
        a("node", vec![format!("{hb}\\.claude\\hooks\\GitHub-Rate-Hook.JS")], false, "orig: args backslash caps"),
        c(format!("node \"{h}/.claude/hooks/dotskills-wip-hook.js\""), false, "orig: dotskills-wip"),
        c(format!("node \"{h}/.claude/hooks/dotskills-guard-hook.js\""), false, "orig: dotskills- prefix"),
        c(format!("node \"{h}/.claude/hooks/dotskills.js\""), false, "orig: dotskills exact"),
        c(format!("node \"{h}/.claude/hooks/mydotskills-hook.js\""), true, "orig: mydotskills"),
        c("node C:/mytools/parallel-work-hook.js".to_owned(), false, "orig: other dir"),
        c(format!("bash \"{h}/.claude/skills/codemap/hooks/h\""), false, "orig: area B in canon"),
        c(format!("bash \"{h}/.claude/skills/heretic/hooks/h\""), true, "orig: area B out of canon"),
        c(format!("bash \"{h}/.claude/skills/codemap-evil/hooks/h\""), true, "orig: codemap-evil"),
        c(format!("node \"{h}/.claude/hooks/github-rate.cmd\""), false, "orig: .cmd no -hook"),
        c(format!("node \"{h}/.claude/hooks/github-rate-hook.txt\""), true, "orig: unknown ext"),
        a("node", vec![], false, "orig: empty args"),
        c(format!("bash \"{ms}/.claude/skills/heretic/hooks/h\""), true, "orig: MSYS area B"),
        c(format!("node \"{h}/.claude/hooks/parallel-work-hook.js\""), true, "orig: parallel-work"),
        a("node", vec!["--require".to_owned(), format!("{h}/.claude/hooks/github-rate-hook.js")], false, "orig: --require arg"),
        c(format!("node \"{h}/.claude/hooks/../hooks/parallel-work-hook.js\""), true, "orig: .. folds back in"),
        c(format!("node \"{h}/.claude/hooks/../../evil/parallel-work-hook.js\""), false, "orig: .. leaves area"),
        c(format!("node \"{h}/.claude/hooks//github-rate-hook.js\""), false, "orig: empty segment"),
        c(format!("node \"{h}/.claude/HOOKS/github-rate-hook.js\""), false, "orig: caps dir"),
        a("node", vec![format!("{hb}/.claude\\hooks/parallel-work-hook.js")], true, "orig: mixed slashes"),
        c(format!("node \"{h}/.claude/hooks-extra/parallel-work-hook.js\""), false, "orig: hooks-extra is not hooks"),
        c(format!("node \"{h}/.claude/skills/codemap\""), false, "orig: folder itself"),
        c("node C:/Other/.claude/hooks/parallel-work-hook.js".to_owned(), false, "orig: other home"),
        c("node .claude/hooks/parallel-work-hook.js".to_owned(), false, "orig: relative"),
        c(format!("node {h}/.claude/hooks/parallel-work-hook.js"), false, "orig: unquoted space path splits"),
        // ---- 영역 A: 확장자 8종 · -hook 접미 · 줄기 ----
        c(format!("node \"{h}/.claude/hooks/github-rate-hook\""), false, "A: no ext, -hook stripped"),
        c(format!("node \"{h}/.claude/hooks/github-rate\""), false, "A: no ext, no suffix"),
        c(format!("node \"{h}/.claude/hooks/github-rate-hook-hook.js\""), true, "A: only one -hook is stripped"),
        c(format!("node \"{h}/.claude/hooks/github-rate-hook.js.bak\""), true, "A: .bak unknown ext"),
        c(format!("node \"{h}/.claude/hooks/github-rate.js.js\""), true, "A: only the last ext is stripped"),
        c(format!("node \"{h}/.claude/hooks/-hook.js\""), true, "A: empty stem"),
        c(format!("node \"{h}/.claude/hooks/.js\""), true, "A: dot file"),
        c(format!("node \"{h}/.claude/hooks/dotskills\""), false, "A: dotskills no ext"),
        c(format!("node \"{h}/.claude/hooks/dotskills-.js\""), false, "A: dotskills- empty tail"),
        c(format!("node \"{h}/.claude/hooks/dotskillsx.js\""), true, "A: dotskillsx"),
        c(format!("node \"{h}/.claude/hooks/DotSkills-Wip-Hook.JS\""), false, "A: dotskills caps"),
        c(format!("node \"{h}/.claude/hooks/dotskills-hook.js\""), false, "A: dotskills-hook stem is dotskills"),
        c(format!("node \"{h}/.claude/hooks/sub/github-rate-hook.js\""), false, "A: nested file name decides"),
        c(format!("node \"{h}/.claude/hooks/github-rate-hook.js/extra\""), true, "A: last segment is extra"),
        c(format!("node \"{h}/.claude/hooks\""), false, "A: the folder itself is not a file"),
        c(format!("node \"{h}/.claude/hooks/\""), false, "A: folder with trailing slash"),
        c(format!("node \"{h}/.claude/hooks/.\""), false, "A: dot segment folder"),
        // ---- 영역 B ----
        c(format!("bash \"{h}/.claude/skills/CODEMAP/hooks/h\""), false, "B: caps folder"),
        c(format!("bash \"{h}/.claude/skills/codemap.bak/hooks/h\""), true, "B: codemap.bak"),
        c(format!("bash \"{h}/.claude/skills/heretic\""), false, "B: folder itself is not inside"),
        c(format!("bash \"{h}/.claude/skills/heretic/\""), false, "B: folder with trailing slash"),
        c(format!("bash \"{h}/.claude/skills/heretic/x\""), true, "B: file in out-of-canon folder"),
        c(format!("bash \"{h}/.claude/skills/../skills/heretic/x\""), true, "B: .. folds back"),
        c(format!("bash \"{h}/.claude/skills/codemap/../heretic/x\""), true, "B: sibling via .."),
        c(format!("bash \"{h}/.claude/skills/codemap/../../hooks/github-rate-hook.js\""), false, "B->A: lands in area A, kept"),
        c(format!("bash \"{h}/.claude/skills/dual-track/hooks/h\""), false, "B: dual-track"),
        c(format!("bash \"{h}/.claude/skills/my skill/x\""), true, "B: folder with space"),
        c(format!("bash '{h}/.claude/skills/heretic/x'"), true, "B: single quotes"),
        // ---- 그 밖 · 홈 비교 ----
        c(format!("node \"{h}/.claude/settings.json\""), false, "other: settings.json"),
        c(format!("node \"{h}/.claude/hook/x.js\""), false, "other: hook (singular)"),
        c(format!("node \"{h}/.claudeX/hooks/x.js\""), false, "other: .claudeX"),
        c(format!("node \"{h}x/.claude/hooks/x.js\""), false, "other: home name + x (segment boundary)"),
        c(format!("node \"{h}/sub/.claude/hooks/x.js\""), false, "other: nested under home"),
        c(format!("node \"{h}/../home dir/.claude/hooks/x.js\""), true, "home: .. back into home"),
        c("node \"D:/ds11a1 fake/home dir/.claude/hooks/x.js\"".to_owned(), false, "home: other drive"),
        c("node \"E:/ds11a1 fake/home dir2/.claude/hooks/x.js\"".to_owned(), false, "home: home dir2"),
        c(format!("node \"{hu}/.claude/hooks/x.js\""), true, "home: upper-case path"),
        c(format!("\"{h}/.claude/hooks/x.js\""), true, "command is itself the path"),
        c(format!("'{h}/.claude/hooks/x.js' --flag"), true, "command single-quoted path + flag"),
        c(format!("node --require=\"{h}/.claude/hooks/x.js\""), false, "other: --opt=path is one non-path token"),
        c(format!("node \"{h}/.claude/hooks/../../../../../../evil/x.js\""), false, "other: .. past the top"),
        c(format!("node {hb}\\.claude\\hooks\\x.js"), false, "other: unquoted backslash path with space splits"),
        c(format!("node \"{ms}/.claude/hooks/x.js\""), true, "MSYS: area A"),
        c(format!("node \"{ms}/.claude/hooks/github-rate-hook.js\""), false, "MSYS: area A kept"),
        c(format!("node \"{}/.claude/hooks/x.js\"", ms.replacen("/e/", "/E/", 1)), true, "MSYS: capital drive letter"),
        c("".to_owned(), false, "empty command"),
        c("node --version".to_owned(), false, "no path token"),
        // ---- 두 영역 토큰이 한 훅에 ----
        a(
            "node",
            vec![format!("{h}/.claude/hooks/x.js"), format!("{h}/.claude/skills/codemap/x")],
            true,
            "two zones: A removes",
        ),
        a(
            "node",
            vec![format!("{h}/.claude/hooks/github-rate-hook.js"), format!("{h}/.claude/skills/heretic/x")],
            true,
            "two zones: B removes",
        ),
        a(
            "node",
            vec![format!("{h}/.claude/hooks/github-rate-hook.js"), format!("{h}/.claude/skills/codemap/x")],
            false,
            "two zones: both keep",
        ),
        a(
            "node",
            vec![format!("{h}/.claude/hooks/x.js"), format!("{h}/.claude/skills/heretic/x")],
            true,
            "two zones: both remove",
        ),
        a(
            "node",
            vec!["--flag".to_owned(), "C:/elsewhere/x.js".to_owned(), format!("{h}/.claude/hooks/x.js")],
            true,
            "path token behind other tokens",
        ),
        c(format!("node \"{h}/.claude/hooks/github-rate-hook.js\" \"{h}/.claude/hooks/x.js\""), true, "command: second path removes"),
    ];
    // 확장자 8종(소문자·대문자): 줄기가 base 이면 남고, 아니면 지운다.
    for ext in ["js", "mjs", "cjs", "sh", "ps1", "cmd", "bat", "exe"] {
        let keep: &'static str = Box::leak(format!("A: base .{ext}").into_boxed_str());
        let drop: &'static str = Box::leak(format!("A: other .{ext}").into_boxed_str());
        let keep_up: &'static str = Box::leak(format!("A: base .{} caps", ext.to_uppercase()).into_boxed_str());
        v.push(c(format!("run \"{h}/.claude/hooks/github-rate-hook.{ext}\""), false, keep));
        v.push(c(format!("run \"{h}/.claude/hooks/other-hook.{ext}\""), true, drop));
        v.push(c(format!("run \"{h}/.claude/hooks/Github-Rate.{}\"", ext.to_uppercase()), false, keep_up));
    }
    v
}

#[test]
fn hook_territory_table() {
    let env = Env::new();
    let input = env.input();
    let mut bad = vec![];
    for (command, args, removed, name) in territory_cases(&env) {
        let got = hook_is_removed(&command, &args, &input);
        if got != removed {
            bad.push(format!("{name}: command={command:?} args={args:?} want removed={removed} got {got}"));
        }
    }
    assert!(bad.is_empty(), "{} 건 불일치:\n{}", bad.len(), bad.join("\n"));
    // 정본·base_hooks 가 바뀌면 판정도 바뀐다.
    let env2 = Env::new();
    let (h, _) = (fwd_path(&fake_home()), 0);
    let mut canon2 = env2.canon.clone();
    canon2.insert("heretic".to_owned());
    let base2 = vec!["parallel-work".to_owned()];
    let input2 = dotskills::host::claude_apply::settings_edit::PlanInput {
        canon: &canon2,
        home: &env2.home,
        base_hooks: &base2,
        skill_dirs: &env2.dirs,
    };
    assert!(!hook_is_removed(&format!("bash \"{h}/.claude/skills/heretic/x\""), &[], &input2));
    assert!(!hook_is_removed(&format!("node \"{h}/.claude/hooks/parallel-work-hook.js\""), &[], &input2));
    assert!(hook_is_removed(&format!("node \"{h}/.claude/hooks/github-rate-hook.js\""), &[], &input2));
    let none: Vec<String> = vec![];
    let input3 = dotskills::host::claude_apply::settings_edit::PlanInput { base_hooks: &none, ..input };
    assert!(hook_is_removed(&format!("node \"{h}/.claude/hooks/github-rate-hook.js\""), &[], &input3));
    assert!(!hook_is_removed(&format!("node \"{h}/.claude/hooks/dotskills-x.js\""), &[], &input3));
}

#[test]
fn hook_territory_table_through_plan_matches_function() {
    // 같은 표를 plan_settings 로도 돌린다: 제거 대상 훅마다 동작 줄이 하나고, 남는 훅만 문서에 남는다.
    let env = Env::new();
    let cases = territory_cases(&env);
    let mut hooks = vec![];
    for (command, args, _, _) in &cases {
        if args.is_empty() {
            hooks.push(cmd_hook(command));
        } else {
            let a: Vec<&str> = args.iter().map(String::as_str).collect();
            hooks.push(cmd_args_hook(command, &a));
        }
    }
    // 이벤트 하나, 그룹 하나에 모두 넣는다(남는 훅이 있으니 그룹은 남는다).
    let doc = hooks_doc(&format!("\"PreToolUse\": [{{\"matcher\": \"Bash\", \"hooks\": [{}]}}]", hooks.join(", ")));
    let plan = plan_ok(doc.as_bytes(), &env);
    let removed: Vec<&String> = hooks.iter().zip(&cases).filter(|(_, c)| c.2).map(|(h, _)| h).collect();
    assert_eq!(plan.actions.len(), removed.len(), "{:?}", plan.actions);
    let kept: Vec<&String> = hooks.iter().zip(&cases).filter(|(_, c)| !c.2).map(|(h, _)| h).collect();
    let want = hooks_doc(&format!(
        "\"PreToolUse\": [{{\"matcher\": \"Bash\", \"hooks\": [{}]}}]",
        kept.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
    ));
    assert_eq!(String::from_utf8(plan.new_bytes.unwrap()).unwrap(), want);
    // 줄은 파일 순서대로 `remove-hook PreToolUse <훅 글자>` 다.
    for (line, (command, args, _, name)) in plan.actions.iter().zip(cases.iter().filter(|c| c.2)) {
        assert_eq!(line, &format!("remove-hook PreToolUse {}", hook_text(command, args)), "{name}");
    }
}

#[test]
fn hook_tokens_and_text_table() {
    let t = |s: &str| split_command_tokens(s);
    let v = |xs: &[&str]| xs.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    let cases: Vec<(&str, Vec<String>)> = vec![
        ("node a b", v(&["node", "a", "b"])),
        ("  node \t a\t\tb  ", v(&["node", "a", "b"])),
        ("", v(&[])),
        ("   ", v(&[])),
        ("node \"a b\" c", v(&["node", "a b", "c"])),
        ("node 'a b' c", v(&["node", "a b", "c"])),
        ("node \"it's\" 'say \"hi\"'", v(&["node", "it's", "say \"hi\""])),
        ("pre\"fix dir\"/x", v(&["prefix dir/x"])),
        ("\"a\"\"b\"", v(&["ab"])),
        ("node \"\"", v(&["node", ""])),
        ("node \"E:\\a b\\c.js\" d", v(&["node", "E:\\a b\\c.js", "d"])),
        ("node E:\\a\\b.js", v(&["node", "E:\\a\\b.js"])),
        ("node \"unclosed path/x.js", v(&["node", "unclosed path/x.js"])),
        ("node 'unclosed a  b", v(&["node", "unclosed a  b"])),
        ("node a\\\"b c\"", v(&["node", "a\\b c"])),
        ("node\nx y", v(&["node\nx", "y"])),
        ("node\u{a0}x", v(&["node\u{a0}x"])),
        ("node \"a\tb\"", v(&["node", "a\tb"])),
    ];
    for (input, want) in cases {
        assert_eq!(t(input), want, "{input:?}");
    }
    let s = |xs: &[&str]| xs.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    assert_eq!(hook_text("node", &s(&[])), "node");
    assert_eq!(hook_text("node", &s(&["a"])), "node a");
    assert_eq!(hook_text("node", &s(&["a b", "--c", "E:\\x\\y"])), "node a b --c E:\\x\\y");
    assert_eq!(hook_text("node \"x\"", &s(&["a"])), "node \"x\" a");
    assert_eq!(hook_text("", &s(&["a"])), " a");
    assert_eq!(hook_text("", &s(&[])), "");
}

#[test]
fn path_normalization_table() {
    let s = |xs: &[&str]| Some(xs.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>());
    let cases: Vec<(&str, Option<Vec<String>>)> = vec![
        ("E:\\A\\b", s(&["e:", "a", "b"])),
        ("e:/a//b/./c", s(&["e:", "a", "b", "c"])),
        ("E:/a/b/../c", s(&["e:", "a", "c"])),
        ("E:\\a\\b\\", s(&["e:", "a", "b"])),
        ("E:/a/..", s(&["e:"])),
        ("E:\\", s(&["e:"])),
        ("e:", s(&["e:"])),
        ("/e/a/b", s(&["e:", "a", "b"])),
        ("/E/a", s(&["e:", "a"])),
        ("/e", s(&["e:"])),
        ("/e/", s(&["e:"])),
        ("/ee/a", s(&["ee", "a"])),
        ("/usr/bin", s(&["usr", "bin"])),
        ("rel/x", s(&["rel", "x"])),
        ("e/a", s(&["e", "a"])),
        ("./x/../y", s(&["y"])),
        (".", s(&[])),
        ("", s(&[])),
        ("//", s(&[])),
        ("가/나\\다", s(&["가", "나", "다"])),
        ("É/Ü", s(&["é", "ü"])),
        ("\\\\server\\share\\x", s(&["server", "share", "x"])),
        ("../x", None),
        ("..", None),
        ("a/../..", None),
        ("E:/..", None),
        ("E:/a/../..", None),
        ("/e/..", None),
        ("/usr/../..", None),
    ];
    for (input, want) in cases {
        assert_eq!(normalize_path(input), want, "{input:?}");
    }
}

#[test]
fn home_forms_equivalent() {
    // 홈 문자열의 모양(역슬래시·슬래시·MSYS·대소문자·끝 슬래시·`.`·`..`·빈 마디)이 달라도 같은 계획이 나온다.
    let home = fake_home();
    let base = settings_base(&home);
    let want = plan_ok(base.as_bytes(), &Env::new());
    assert_eq!(want.actions.len(), 4);
    let native = home.to_string_lossy().into_owned();
    let forms = vec![
        native.clone(),
        fwd_path(&home),
        msys(&home),
        native.to_uppercase(),
        native.to_lowercase(),
        format!("{native}\\"),
        format!("{}//", fwd_path(&home)),
        "E:\\ds11a1 fake\\.\\home dir".to_owned(),
        "E:\\ds11a1 fake\\x\\..\\home dir".to_owned(),
        "E:\\\\ds11a1 fake\\\\home dir".to_owned(),
    ];
    for f in forms {
        let p = plan_ok(base.as_bytes(), &Env::new().with_home(&f));
        assert_eq!(p.new_bytes, want.new_bytes, "home={f:?}");
        assert_eq!(p.actions, want.actions, "home={f:?}");
    }
    // 다른 홈이면 훅은 한 줄도 지우지 않지만 플러그인 규칙은 그대로 적용된다.
    for other in ["E:\\ds11a1 fake\\home dir2", "D:\\ds11a1 fake\\home dir", "E:\\ds11a1 fake\\home", "E:\\ds11a1 fake\\home dir\\sub"] {
        let p = plan_ok(base.as_bytes(), &Env::new().with_home(other));
        assert_eq!(p.actions, vec!["enable-plugin superpowers@claude-plugins-official", "disable-plugin rogue@evil-market"], "home={other:?}");
        let text = String::from_utf8(p.new_bytes.unwrap()).unwrap();
        assert!(text.contains("parallel-work-hook") && text.contains("humanize-korean-hook"), "home={other:?}");
    }
    let _ = bs_json(&home);
}
