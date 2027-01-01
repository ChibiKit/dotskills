//! 같은 입력을 엔진과 JS 훅에 넣고 답을 글자까지 견준다. 결정 기억의 규칙을 두 언어로 적어 두었으므로 한쪽만 고치면 여기서 드러난다.

use crate::hook_common::{edit, file_url, node, repo, slash, Sandbox};
use serde_json::{json, Value};
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

/// 등록된 명령이 부르는 것과 같은 함수를 프로세스 하나에서 차례로 부른다.
const JS_HOOKS: &str = r#"
import fs from "node:fs";
const { bridge, pretool, hooks, cases } = JSON.parse(fs.readFileSync(0, "utf8"));
process.env.DOTSKILLS_HOOK_BRIDGE = "1";
const { antigravity, grok, runHooks } = await import(bridge), { normalizeHookEvent } = await import(bridge), { handle } = await import(pretool);
const out = [];
for (const [host, event, input] of cases) {
  if (host === "antigravity") out.push(await antigravity(event, hooks, input));
  else if (host === "grok") out.push(await grok(event, hooks, input));
  else if (host === "opencode") out.push(await runHooks(hooks, event, { ...input, ...normalizeHookEvent(host, event, input) }));
  else out.push((await handle({ ...input, hook_event_name: event }, { args: [] })) ?? {});
}
process.stdout.write(JSON.stringify(out.map((answer) => JSON.stringify(answer))));"#;

type Case = (&'static str, &'static str, Value);

/// 두 쪽이 서로의 영수증을 보지 않도록 세션 이름만 다르게 한다.
fn renamed(input: &Value, prefix: &str) -> Value {
    let mut input = input.clone();
    for key in ["session_id", "sessionId", "sessionID", "conversationId"] {
        if let Some(name) = input.get(key).and_then(Value::as_str) {
            input[key] = format!("{prefix}{name}").into();
        }
    }
    input
}

/// 한 세션의 호출은 차례로, 서로 다른 세션은 함께 부른다.
fn run_all(home: &Sandbox, cases: &[Case]) -> Vec<(String, String)> {
    const WORKERS: usize = 8;
    let name = |input: &Value| ["session_id", "sessionId", "sessionID", "conversationId"].iter().find_map(|key| input.get(*key)).cloned();
    let mut sessions: Vec<(Option<Value>, Vec<usize>)> = Vec::new();
    for (at, (_, _, input)) in cases.iter().enumerate() {
        match sessions.iter_mut().find(|(known, _)| *known == name(input)) {
            Some((_, calls)) => calls.push(at),
            None => sessions.push((name(input), vec![at])),
        }
    }
    let (next, sessions) = (AtomicUsize::new(0), &sessions);
    let mut done: Vec<_> = std::thread::scope(|scope| {
        let work = || {
            let mut mine = Vec::new();
            while let Some((_, calls)) = sessions.get(next.fetch_add(1, Ordering::Relaxed)) {
                mine.extend(calls.iter().map(|&at| (at, home.text_with(cases[at].0, cases[at].1, &renamed(&cases[at].2, "rs-"), Sandbox::PATIENT))));
            }
            mine
        };
        let workers: Vec<_> = (0..WORKERS).map(|_| scope.spawn(work)).collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap()).collect()
    });
    done.sort_by_key(|(at, _)| *at);
    done.into_iter().map(|(_, answer)| answer).collect()
}

fn compare(home: &Sandbox, cases: &[Case]) -> Vec<Value> {
    let theirs: Vec<_> = cases.iter().map(|(host, event, input)| json!([host, event, renamed(input, "js-")])).collect();
    let input = json!({
        "bridge": file_url(&home.dot.join("hooks/hook-bridge.mjs")),
        "pretool": file_url(&home.dot.join("decision-memory/hooks-handlers/on-pretool.mjs")),
        "hooks": home.hooks(), "cases": theirs,
    });
    let out = node(JS_HOOKS, &input, |command| home.env(command));
    let theirs: Vec<String> = serde_json::from_slice(&out.stdout).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&out.stderr)));
    let mut differ = Vec::new();
    let ours = run_all(home, cases);
    for (((host, event, input), (ours, path)), theirs) in cases.iter().zip(&ours).zip(&theirs) {
        assert_ne!(path, "js", "엔진이 처리하지 못했다: {input}");
        if ours != theirs {
            differ.push(format!("{host} {event} {input}\n  엔진: {ours}\n  JS:   {theirs}"));
        }
    }
    assert!(differ.is_empty(), "{}건이 다르다\n{}", differ.len(), differ.join("\n"));
    theirs.iter().map(|text| serde_json::from_str(text).unwrap()).collect()
}

fn records() -> Value {
    json!([
        {"kind": "decision", "text": "버튼은 파란색", "scope": "ui/"},
        {"kind": "decision", "text": "스키마는 손으로 고치지 않는다", "scope": "**/*.sql, 마이그레이션"},
        {"kind": "decision", "text": "`src/app.ts` 는 진입점만 둔다"},
        {"kind": "decision", "text": "도커 이미지는 slim 만 쓴다", "scope": "docker build"},
        {"kind": "decision", "text": "빌드는 `npm run build` 로만 한다"},
        {"kind": "decision", "text": "배포는 금요일에 하지 않는다", "scope": "배포; deploy"},
        {"kind": "decision", "text": "공백 폴더를 쓴다", "scope": "my dir/"},
        {"kind": "decision", "text": "긴 글 ".repeat(80), "scope": "long/"},
        {"kind": "decision", "text": "이모지 😀 와 ẞtraße 는 그대로", "scope": "Straße/*.md"},
        {"kind": "correction", "text": "결제 금액은 서버에서만 정한다", "scope": "pay/", "grade": "critical"},
        {"kind": "correction", "text": "비밀키를 커밋하지 않는다", "scope": "config/**/*.env"},
        {"kind": "correction", "text": "git push --force 를 쓰지 않는다", "scope": "git push"},
        {"kind": "correction", "text": "환불 처리는 서버 검증 뒤에 한다", "scope": "refund/"},
        {"kind": "correction", "text": "환불 처리는 서버 검증 뒤에 해야 한다", "scope": "refund/"},
        {"kind": "correction", "text": "보안 문구지만 일반이다", "scope": "calm/", "grade": "normal"},
        {"kind": "decision", "text": "하나", "scope": "many/", "grade": "critical"},
        {"kind": "decision", "text": "둘", "scope": "many/", "grade": "security"},
        {"kind": "decision", "text": "셋", "scope": "many/", "grade": "destructive"},
        {"kind": "decision", "text": "넷\n여러   줄\t글", "scope": "many/", "grade": "critical"},
        {"kind": "decision", "text": "다섯", "scope": "many/", "grade": "critical"},
        {"kind": "decision", "text": "여섯", "scope": "many/"},
        {"kind": "decision", "text": "일곱", "scope": "many/"},
        {"kind": "decision", "text": "여덟", "scope": "many/"},
    ])
}

fn home() -> Sandbox {
    let home = Sandbox::new(records());
    for file in ["ui/a.ts", "pay/a.ts", "my dir/x.txt", "db/a.sql", "src/app.ts", "long/a"] {
        fs::create_dir_all(home.work.join(file).parent().unwrap()).unwrap();
        fs::write(home.work.join(file), "").unwrap();
    }
    home
}

#[test]
fn shell_commands_agree() {
    let home = home();
    let commands = [
        "node pay/a.ts", "node ./pay/a.ts", "cd pay && node a.ts", "cat pay/a.ts", "cat pay/a.ts > ui/b.ts", "rm -rf ui", "ls && git push --force",
        "git push origin main", "git -C x push", "git status; git push", "git log | cat", "echo 'git push'", "echo \"$(git push)\"", "echo hi 2>&1",
        "echo hi > /dev/null", "docker build .", "docker  build -t a .", "npm run build", "npx npm run build", "timeout 10 npm run build",
        "env A=1 -u B docker build .", "A=1 B=2 docker build .", "if true; then docker build .; fi", "bash -c 'docker build .'", "bash -c \"node pay/a.ts\"",
        "cp 'my dir/x.txt' z", "cp \"my dir/x.txt\" z", "cp my\\ dir/x.txt z", "node \"pay/a file.ts\"", "psql -f db/a.sql", "psql --file=db/a.sql", "psql -fdb/a.sql",
        "tool a.sql,b.ts", "tool HEAD:pay/a.ts", "tool C:\\pay\\a.ts", "tool ~/pay/a.ts", "tool $HOME/pay/a.ts", "tool ../work/pay/a.ts", "tool ../other/pay/a.ts",
        "node src/app.ts # pay/a.ts", "node x \\\n pay/a.ts", "node x `\n pay/a.ts", "$x = 'pay/a.ts'; tool $x", "Remove-Item pay\\a.ts", "Get-Content pay\\a.ts",
        "& \"pay/a.ts\"", "tool \"unterminated pay/a.ts", "tool 'it''s' pay/a.ts", "배포 실행", "./배포를.sh", "deploy --now", "make DEPLOY", "find . -name x -delete",
        "find pay -name x", "git diff --output=pay/a.ts", "tool config/a/b/c.env", "tool config/c.env", "tool config/c.envx", "tool Straße/a.md", "tool STRASSE/a.md",
        "tool many/a", "tool long/a", "tool refund/a", "tool calm/a", "tool", "codex --version", "  ", ";;;", "(cd ui; touch a.ts)", "{ node ui/a.ts; }", "tool pay", "tool payments/a",
        "tool \u{a0}pay/a.ts", "tool😀 ui/a.ts", "tool 'pay/a.ts' \"ui/a.ts\" db/a.sql",
    ];
    let mut cases = Vec::new();
    for (at, command) in commands.iter().enumerate() {
        for tool in ["Bash", "PowerShell", "exec_command"] {
            let input = json!({"session_id": format!("{tool}{at}"), "cwd": slash(&home.work), "tool_name": tool, "tool_input": {"command": command}});
            cases.push(("claude", "PreToolUse", input));
        }
    }
    let extra = [
        json!({"command": ["node", "pay/a.ts"]}), json!({"cmd": "node a.ts", "workdir": "pay"}), json!({"command": "node a.ts", "Cwd": "pay"}),
        json!({"command": ["a", 1]}), json!({"command": 3}), json!({"command": null, "cmd": "node pay/a.ts"}), json!([]), json!("x"), json!(null),
    ];
    for (at, args) in extra.into_iter().enumerate() {
        cases.push(("claude", "PreToolUse", json!({"session_id": format!("x{at}"), "cwd": slash(&home.work), "tool_name": "shell", "tool_input": args})));
    }
    let found = compare(&home, &cases);
    // 걸리지 않는 답만 견주고 있지 않은지 본다.
    assert!(found.iter().filter(|out| **out != json!({})).count() > 60);
    assert!(found.iter().filter(|out| out.pointer("/hookSpecificOutput/permissionDecision").is_some()).count() > 30);
}

/// 환경변수 값을 찍는 명령의 목록은 `tests/env-dump-guard.test.mjs` 하나다. 한 줄에 `["도구", 명령]` 하나를 적는다.
#[test]
fn env_dumps_are_denied_alike() {
    let file = fs::read_to_string(repo("tests/env-dump-guard.test.mjs")).unwrap();
    let list = |name: &str| -> Vec<Value> {
        let lines = file.lines().skip_while(|line| *line != format!("const {name} = [")).skip(1).take_while(|line| *line != "];");
        lines.map(|line| serde_json::from_str(line.trim().trim_end_matches(',')).unwrap_or_else(|e| panic!("{line}: {e}"))).collect()
    };
    let home = Sandbox::new(json!([]));
    for (name, denied) in [("BLOCKED", true), ("ALLOWED", false)] {
        let commands = list(name);
        assert!(commands.len() > 50, "{name} 목록을 읽지 못했다");
        let call = |(at, pair): (usize, &Value)| {
            ("claude", "PreToolUse", json!({"session_id": format!("{name}{at}"), "cwd": slash(&home.work), "tool_name": pair[0], "tool_input": {"command": pair[1]}}))
        };
        let answers = compare(&home, &commands.iter().enumerate().map(call).collect::<Vec<_>>());
        for (answer, command) in answers.iter().zip(&commands) {
            assert_eq!(answer.pointer("/hookSpecificOutput/permissionDecision").is_some(), denied, "{command}");
        }
    }
    let hosts = [
        ("codex", json!({"session_id": "h", "tool_name": "exec_command", "tool_input": {"cmd": "env"}})),
        ("antigravity", json!({"conversationId": "h", "toolCall": {"name": "run_command", "args": {"CommandLine": "gci env:"}}})),
        ("opencode", json!({"sessionID": "h", "tool": "bash", "input": {"command": "echo $GH_TOKEN"}})),
        ("grok", json!({"sessionId": "h", "toolName": "run_terminal_command", "toolInput": {"command": "printenv"}})),
    ];
    // 한 줄 코드도 호스트마다 막고, 이름만 보는 것은 지나간다.
    for (command, denied) in [
        (r#"node -e "console.log(process.env)""#, true),
        (r#"python -c "import os; print(os.environ)""#, true),
        (r#"node -e "console.log(Object.keys(process.env))""#, false),
        (r#"python -c "import os; print(list(os.environ))""#, false),
    ] {
        let calls = [
            ("claude", json!({"session_id": "i", "tool_name": "Bash", "tool_input": {"command": command}})),
            ("codex", json!({"session_id": "i", "tool_name": "exec_command", "tool_input": {"cmd": command}})),
            ("antigravity", json!({"conversationId": "i", "toolCall": {"name": "run_command", "args": {"CommandLine": command}}})),
            ("opencode", json!({"sessionID": "i", "tool": "bash", "input": {"command": command}})),
            ("grok", json!({"sessionId": "i", "toolName": "run_terminal_command", "toolInput": {"command": command}})),
        ];
        for (answer, (host, _)) in compare(&home, &calls.clone().map(|(host, input)| (host, "PreToolUse", input))).iter().zip(&calls) {
            assert_eq!(answer.to_string().contains("Test-Path Env:<NAME>"), denied, "{host} {command}: {answer}");
        }
    }
    for (host, answer) in hosts.iter().map(|(host, _)| *host).zip(compare(&home, &hosts.clone().map(|(host, input)| (host, "PreToolUse", input)))) {
        assert!(answer.to_string().contains("Test-Path Env:<NAME>"), "{host}: {answer}");
    }
    // 결정을 보지 않는 작업자도 막는다.
    let (out, path) = home.run_with("claude", "PreToolUse", &json!({"tool_name": "Bash", "tool_input": {"command": "env"}}), &[("DUALTRACK_CODEX", "1")]);
    assert!(path == "native" && out.pointer("/hookSpecificOutput/permissionDecision").is_some(), "{path} {out}");
}

#[test]
fn edits_delegations_and_sessions_agree() {
    let home = home();
    let cwd = slash(&home.work);
    let mut cases = Vec::new();
    let counter = AtomicUsize::new(0);
    let next = || format!("s{}", counter.fetch_add(1, Ordering::Relaxed));
    for file in [
        "ui/a.ts", "pay/a.ts", "x/pay/a.ts", "payments/a.ts", "db/a.sql", "a.sql", "src/app.ts", "x/src/app.ts", "my dir/y", "long/x", "Straße/a.md", "Straße/a/b.md",
        "config/a.env", "config/a/b.env", "refund/x", "calm/x", "UI/A.ts", "../work/pay/x", "../pay/x", "",
    ] {
        // 두 번째 호출은 같은 기록으로 막지 않는다.
        let session = next();
        for _ in 0..2 {
            cases.push(("claude", "PreToolUse", json!({"session_id": session, "cwd": cwd, "tool_name": "Write", "tool_input": {"file_path": file, "content": "pay/ `docker build`"}})));
        }
    }
    // 여덟 건을 한 번 막고 나머지를 차례로 알린다. 하위 에이전트는 부모가 막힌 것을 물려받는다.
    for host in ["claude", "codex", "antigravity", "opencode", "grok"] {
        let session = next();
        for file in ["many/a", "many/a", "many/b", "many/c", "many/d", "pay/a.ts", "ui/a.ts"] {
            cases.push((host, "PreToolUse", edit(host, &session, &home.work, file)));
            if host == "antigravity" {
                cases.push((host, "PreInvocation", json!({"conversationId": session, "workspacePaths": [cwd], "invocationNum": 1})));
            }
        }
        if matches!(host, "claude" | "grok") {
            for file in ["pay/a.ts", "refund/a", "refund/a"] {
                let mut call = edit(host, &session, &home.work, file);
                call["agent_id"] = "sub".into();
                cases.push((host, "PreToolUse", call));
            }
        }
    }
    // 세션을 모르면 막지 않고 알린다.
    cases.push(("claude", "PreToolUse", json!({"cwd": cwd, "tool_name": "Edit", "tool_input": {"file_path": "pay/a.ts"}})));
    for text in ["`pay/a.ts` 를 고쳐라", "배포를 준비해라", "docker 로 build", "ui/a.ts, db/a.sql 확인", "\"my dir/x.txt\" 를 읽어라", "아무 일도 아니다", "git push 를 해라"] {
        for tool in ["Task", "SendMessage", "spawn_agent"] {
            cases.push(("codex", "PreToolUse", json!({"session_id": next(), "cwd": cwd, "tool_name": tool, "tool_input": {"prompt": text, "deep": [{"x": text}]}})));
        }
    }
    let patch = "*** Begin Patch\n*** Add File: ui/n.ts\n+a\n*** Update File: pay/a.ts  \n*** Move to: db/z.sql\n*** Delete File: gone\n*** End Patch";
    cases.push(("codex", "PreToolUse", json!({"session_id": next(), "cwd": cwd, "tool_name": "apply_patch", "tool_input": {"input": patch}})));
    // 저장소의 하위 폴더에서 부른다.
    cases.push(("claude", "PreToolUse", json!({"session_id": next(), "cwd": format!("{cwd}/src"), "tool_name": "Edit", "tool_input": {"file_path": "../pay/a.ts"}})));
    compare(&home, &cases);
}

#[test]
fn session_start_lists_and_conflicts_agree() {
    for (records, checklist) in [
        (records(), ""),
        (json!([]), ""),
        (json!([{"kind": "decision", "text": "처음"}, {"kind": "decision", "text": "바꾼 결정", "replaces": {"kind": "decision", "id": 1}}]), "- [ ] A1 예전대로 한다 (dm #1)\n- [x] A2 끝남 dm #1\n```\n- [ ] A3 dm #1\n```\n- [~] B4 없는 번호 dm: 1+99\n"),
        (Value::Array((0..80).map(|at| json!({"kind": if at % 3 == 0 { "correction" } else { "decision" }, "text": format!("기록 {at} {}", "가나다 ".repeat(at % 40)), "scope": if at % 2 == 0 { json!("work") } else { json!(null) }})).collect()), "- [ ] C1 dm #3·#4\n"),
    ] {
        let home = Sandbox::new(records);
        if !checklist.is_empty() {
            fs::write(home.work.join("CHECKLIST.md"), checklist).unwrap();
        }
        let cwd = slash(&home.work);
        for host in ["claude", "codex", "antigravity", "opencode", "grok"] {
            for source in ["startup", "poll_event"] {
                let session = if host == "antigravity" { "conversationId" } else if host == "grok" { "sessionId" } else { "session_id" };
                let start = |name: &str| json!({session: format!("{name}-{host}-{source}"), "cwd": cwd, "source": source});
                let ours = home.text_with(host, "SessionStart", &start("rs"), Sandbox::PATIENT);
                let theirs = home.text_with(host, "SessionStart", &start("js"), &[("DOTSKILLS_HOOK_ENGINE", "js")]);
                assert_eq!((ours.1.as_str(), theirs.1.as_str()), ("native", "js"));
                assert_eq!(ours.0, theirs.0, "{host} {source}");
                if host == "grok" {
                    let after = |name: &str, set: &[(&str, &str)]| home.text_with(host, "PostToolUse", &start(name), set).0;
                    assert_eq!(after("rs", Sandbox::PATIENT), after("js", &[("DOTSKILLS_HOOK_ENGINE", "js")]), "{source}");
                }
            }
        }
    }
}
