//! 개인키 파일의 본문을 읽는 호출은 종료 코드 2 로 막고, 공개키·소스·목록·삭제·권한 명령은 하나도 막지 않는다.

use crate::hook_common::Sandbox;
use serde_json::{json, Value};
use std::process::Output;

const KEYS: &[&str] = &[
    "example-private.key", "server.key", "SERVER.KEY", "server.pem", "client.p12", "client.pfx", "store.jks", "login.ppk", "vault.kdbx", "a.pkcs8", "AuthKey.p8",
    "id_rsa", "ID_RSA", "id_ed25519", "id_ecdsa", "id_dsa", "id_xmss", "signing.key", "updater.key", "updater-v2.key", "my_private.key", "app.private.key",
    "/srv/certs/server.key", "~/.ssh/id_ed25519", r"certs\server.pem", r"X:\certs\id_rsa", "my (old) certs/server (1).key", "server.key.", "server.key::$DATA", "file:///srv/server.pem",
];

const SAFE_FILES: &[&str] = &[
    "id_ed25519.pub", "id_rsa.pub", "updater.key.pub", "server.pem.pub", "SERVER.KEY.PUB", "key.ts", "keyboard.rs", "hotkey.js", "primary_key.sql", "api-key.md", "private.test.ts",
    "signing.key.example", "private_key.rs", "id_rsa.md", "server.key/readme.md", "pem.rs", "monkey", "key", ".key", "",
];

const READS: &[(&str, &str)] = &[
    ("PowerShell", "Get-Content server.key"),
    ("PowerShell", r"gc -Raw .\certs\server.pem"),
    ("PowerShell", "Get-Content -Path:server.key"),
    ("PowerShell", "$text = Get-Content 'server.key'"),
    ("PowerShell", "$text=(Get-Content \"server.key\" -Raw).Trim()"),
    ("PowerShell", "$file = 'server.key'; Get-Content $file"),
    ("PowerShell", "Get-ChildItem *.key | Get-Content"),
    ("PowerShell", "Get-ChildItem *.key | ForEach-Object { Get-Content $_ }"),
    ("PowerShell", "foreach ($f in Get-ChildItem *.pem) { gc $f }"),
    ("PowerShell", "if (Test-Path server.key) { type server.key }"),
    ("PowerShell", "[IO.File]::ReadAllText('server.key')"),
    ("PowerShell", "$bytes = [System.IO.File]::ReadAllBytes(\"certs/server.pfx\")"),
    ("PowerShell", "[Convert]::ToBase64String([IO.File]::ReadAllBytes('server.pfx'))"),
    ("PowerShell", "& 'openssl.exe' rsa -in server.key -text"),
    ("PowerShell", "certutil -dump client.pfx"),
    ("PowerShell", "cmd /c type server.key"),
    ("PowerShell", "Select-String -Path server.key -Pattern ."),
    ("PowerShell", "Format-Hex server.key"),
    ("PowerShell", "return Get-Content server.key"),
    ("PowerShell", "$k = Get-Item server.key; Get-Content $k.FullName"),
    ("PowerShell", "'server.key' | Get-Content"),
    ("PowerShell", "ls *.key | % { [IO.File]::ReadAllText($_.FullName) }"),
    ("PowerShell", "Get-Content a.txt,server.key"),
    ("PowerShell", "@'\nprint(open('server.key').read())\n'@ | python -"),
    ("Bash", "find . -name '*.key' | while read -r f; do cat \"$f\"; done"),
    ("Bash", "docker exec web cat /etc/ssl/server.key"),
    ("Bash", "echo ok\r\ncat server.key"),
    ("Bash", "rg BEGIN -g '*.key'"),
    ("Bash", "awk 'BEGIN{while((getline l < \"server.key\")>0) print l}'"),
    ("Bash", "python -c \"print(open(f'{home}/id_rsa').read())\""),
    ("Bash", "cat server.key"),
    ("Bash", "cat 'my server.key'"),
    ("PowerShell", "Get-Content 'server.key','a b.txt'"),
    ("PowerShell", "Get-Content (Join-Path $dir 'server.key' -Resolve)"),
    ("Bash", "cat ~/.ssh/id_rsa"),
    ("Bash", "cd ~/.ssh && cat id_ed25519"),
    ("Bash", "cat \"$HOME/.ssh/id_rsa\""),
    ("Bash", "cat server.k\"e\"y"),
    ("Bash", "c''at 'server.key'"),
    ("Bash", "/bin/cat server.key"),
    ("Bash", "cat ~/.ssh/{id_rsa,id_rsa.pub}"),
    ("Bash", "cat ~/.ssh/id_rsa*"),
    ("Bash", "cat ~/.ssh/id_*"),
    ("Bash", "cat *.pem"),
    ("Bash", "cat id_rsa.pub id_rsa"),
    ("Bash", "cat my\\ old\\ server.key"),
    ("Bash", "sudo cat server.key"),
    ("Bash", "env LANG=C cat server.key"),
    ("Bash", "timeout 5 head -n 3 server.key"),
    ("Bash", "tail -c 100 server.key | wc -c"),
    ("Bash", "less server.key"),
    ("Bash", "more server.key"),
    ("Bash", "sed -n 1,5p server.key"),
    ("Bash", "sed -n -e 1,5p server.key"),
    ("Bash", "awk '{print}' server.key"),
    ("Bash", "strings client.p12"),
    ("Bash", "base64 -w0 id_rsa"),
    ("Bash", "base64 < id_rsa"),
    ("Bash", "gh secret set KEY < server.key"),
    ("Bash", "while read l; do echo $l; done < server.key"),
    ("Bash", "echo \"$(cat server.key)\""),
    ("Bash", "echo \"$(< server.key)\""),
    ("Bash", "echo `cat server.key`"),
    ("Bash", "KEY=$(cat server.key) node app.js"),
    ("Bash", "export KEY=\"$(cat server.key)\""),
    ("Bash", "F=~/.ssh/id_rsa; cat \"$F\""),
    ("Bash", "for f in *.key; do cat \"$f\"; done"),
    ("Bash", "diff <(cat server.key) a.txt"),
    ("Bash", "(cat server.key)"),
    ("Bash", "{ cat server.key; }"),
    ("Bash", "if true; then cat server.key; fi"),
    ("Bash", "bash -lc 'cat server.key'"),
    ("Bash", "bash <<'EOF'\ncat server.key\nEOF"),
    ("Bash", "eval 'cat server.key'"),
    ("Bash", "powershell -NoProfile -Command \"Get-Content server.key\""),
    ("Bash", "ssh host 'cat /etc/ssl/server.key'"),
    ("Bash", "find . -name '*.key' -exec cat {} \\;"),
    ("Bash", "find . -name '*.key' | xargs cat"),
    ("Bash", "grep '' server.key"),
    ("Bash", "openssl rsa -in server.key -text -noout"),
    ("Bash", "openssl pkcs12 -in client.p12 -nodes"),
    ("Bash", "xxd server.key"),
    ("Bash", "python -c \"print(open('server.key').read())\""),
    ("Bash", "python3 -c \"from pathlib import Path; print(Path('certs/server.pem').read_text())\""),
    ("Bash", "py -3 dump.py server.key"),
    ("Bash", "python - <<'EOF'\nprint(open('server.key').read())\nEOF"),
    ("Bash", "echo \"print(open('server.key').read())\" | python"),
    ("Bash", "node -e \"console.log(require('fs').readFileSync('id_rsa','utf8'))\""),
    ("Bash", "node -p 'fs.readFileSync(`server.key`, \"utf8\")'"),
    ("Bash", "node --eval=\"console.log(fs.readFileSync('id_rsa','utf8'))\""),
    ("Bash", "bun -e \"console.log(await Bun.file('server.key').text())\""),
    ("Bash", "deno eval \"console.log(Deno.readTextFileSync('server.key'))\""),
];

const ALLOWED: &[(&str, &str)] = &[
    ("Bash", "while read f; do stat $f; done < <(ls *.key)"),
    ("Bash", "git commit -m \"$(cat <<'EOF'\nblock `cat server.key`\nEOF\n)\""),
    ("Bash", "rg foo -g '!*.key'"),
    ("Bash", "grep -r --exclude=*.pem foo ."),
    ("Bash", "node -e \"console.log(`${o.key}`, require('./a.json'))\""),
    ("Bash", "cat package.json | jq -r .scripts.key"),
    ("Bash", "curl --key server.key https://example.com"),
    ("Bash", "ls -la server.key"),
    ("Bash", "ls ~/.ssh/id_rsa"),
    ("Bash", "ls *.key | head -5"),
    ("Bash", "ls *.key | sort | cat"),
    ("Bash", "stat server.key"),
    ("Bash", "rm -f server.key"),
    ("Bash", "chmod 600 ~/.ssh/id_rsa"),
    ("Bash", "test -f server.key && echo yes"),
    ("Bash", "[ -f server.key ] || echo no"),
    ("Bash", "find . -name '*.key'"),
    ("Bash", "find . -name '*.key' -delete"),
    ("Bash", "find . -name '*.key' | xargs rm"),
    ("Bash", "cat id_ed25519.pub"),
    // 따옴표 안의 공백은 파일 이름의 일부다.
    ("Bash", "cat 'server.key backup.pub'"),
    ("Bash", "cat 'server.key notes.md'"),
    // 따옴표 안의 구두점도 파일 이름의 일부다.
    ("Bash", "cat 'server.key, backup.pub'"),
    ("Bash", "cat \"server.key; backup.pub\""),
    ("PowerShell", "Get-Content 'server.key, backup.pub'"),
    ("Bash", "cat < 'server.key notes.md'"),
    ("Bash", "python3 dump.py 'server.key notes.md'"),
    ("PowerShell", "Get-Content 'server.key backup.pub'"),
    ("Bash", "cat ~/.ssh/id_rsa.pub"),
    ("Bash", "cat ~/.ssh/*.pub"),
    ("Bash", "cat < updater.key.pub"),
    ("Bash", "K=~/.ssh/id_rsa; cat $K.pub"),
    ("Bash", "base64 server.pem.pub"),
    ("Bash", "cat key.ts keyboard.rs hotkey.js primary_key.sql api-key.md private.test.ts"),
    ("Bash", "cat signing.key.example"),
    ("Bash", "cat README.md; ls server.key"),
    ("Bash", "cat notes.md && rm server.key"),
    ("Bash", "rg 'server.key' src/"),
    ("Bash", "grep -rn \"signing.key\" docs/guide.md"),
    ("Bash", "sed -i 's/old.key/new.key/' config.toml"),
    ("Bash", "awk '{print $1.key}' data.txt"),
    ("Bash", "git commit -m 'cat server.key is blocked'"),
    ("Bash", "git add server.key.example && git status"),
    ("Bash", "echo 'run: cat server.key'"),
    ("Bash", "cat > notes.md <<'EOF'\ncat server.key\nEOF"),
    ("Bash", "echo hi # cat server.key"),
    ("Bash", "cat a.txt > server.key"),
    ("Bash", "ssh -i ~/.ssh/id_rsa host tail -f app.log"),
    ("Bash", "ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519"),
    ("Bash", "openssl genrsa -out server.key 2048"),
    ("Bash", "openssl req -newkey rsa:2048 -keyout server.key -out server.csr"),
    ("Bash", "node -e \"console.log(require('fs').existsSync('server.key'))\""),
    ("Bash", "node -e \"const fs=require('fs');console.log(fs.readFileSync('a.json','utf8'), e.key)\""),
    ("Bash", "node -p \"process.env.key\""),
    ("Bash", "node -e \"fs.readdirSync('.').filter(f => f.endsWith('.key'))\""),
    ("Bash", "python -c \"import os; print(os.path.isfile('id_rsa'))\""),
    ("Bash", "python -c \"print(open('a.pub').read())\""),
    ("Bash", "node hotkey.js"),
    ("Bash", "cargo test private_key"),
    ("PowerShell", "Get-Item server.key"),
    ("PowerShell", "Get-ChildItem *.pem"),
    ("PowerShell", "(Get-Item server.key).Length"),
    ("PowerShell", "$size = (Get-Item server.key).Length"),
    ("PowerShell", "Get-ChildItem *.key | Select-Object Name, Length"),
    ("PowerShell", "Get-ChildItem *.key | ForEach-Object { $_.Name }"),
    ("PowerShell", "dir server.key"),
    ("PowerShell", "Remove-Item server.key -Force"),
    ("PowerShell", "del server.key"),
    ("PowerShell", "Test-Path server.key"),
    ("PowerShell", "if (Test-Path server.key) { Get-Content notes.md }"),
    ("PowerShell", "icacls server.key /inheritance:r"),
    ("PowerShell", r"Get-Content $HOME\.ssh\id_ed25519.pub"),
    ("PowerShell", "[IO.File]::Exists('server.key')"),
    ("PowerShell", "[IO.File]::ReadAllText('updater.key.pub')"),
    ("PowerShell", "Select-String -Pattern 'server.key' -Path notes.md"),
];

/// 시험하는 사람의 언어가 섞이지 않게 한다.
const ENGLISH: &[(&str, &str)] = &[("DOTSKILLS_LANG", ""), ("LANG", ""), ("LC_ALL", "")];

fn call(home: &Sandbox, host: &str, input: &Value, set: &[(&str, &str)]) -> Output {
    let set: Vec<_> = ENGLISH.iter().chain(set).copied().collect();
    home.raw(host, "PreToolUse", &home.hooks(), input.to_string().as_bytes(), &set)
}

fn tool(name: &str, input: Value) -> Value {
    json!({"session_id": "s", "tool_name": name, "tool_input": input})
}

/// Claude 의 답이 기대한 꼴인지. 막을 때는 Claude 의 결정 칸이 `deny` 이고, 지나갈 때는 빈 객체다. `ask`·`allow` 도 없어야 한다.
fn answers(out: &Output, denied: bool) -> bool {
    let Ok(answer) = serde_json::from_slice::<Value>(&out.stdout) else { return false };
    if denied {
        answer.pointer("/hookSpecificOutput/permissionDecision").is_some_and(|v| v == "deny")
    } else {
        answer == json!({})
    }
}

/// 막지 않은 것과 잘못 막은 것을 한꺼번에 알린다.
fn check(home: &Sandbox, calls: impl IntoIterator<Item = Value>, code: i32) {
    let right = |input: &Value| {
        let out = call(home, "claude", input, &[]);
        out.status.code() == Some(code) && answers(&out, code == 2)
    };
    let wrong: Vec<_> = calls.into_iter().filter(|input| !right(input)).map(|input| input.to_string()).collect();
    assert!(wrong.is_empty(), "종료 코드 {code} 와 그에 맞는 답이어야 하는 {}건\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn read_tools_cannot_open_private_keys() {
    let home = Sandbox::new(json!([]));
    check(&home, KEYS.iter().map(|file| tool("Read", json!({"file_path": file}))), 2);
    let aliases = ["Read", "read", "READ_FILE", "read_file", "view_file", "View"].iter().flat_map(|name| {
        ["file_path", "path", "Path", "filePath", "AbsolutePath"].iter().map(move |field| tool(name, json!({*field: "certs/server.key"})))
    });
    check(&home, aliases, 2);
    check(&home, [tool("read_many_files", json!({"paths": ["a.md", "id_rsa"]})), tool("Grep", json!({"pattern": ".", "path": "server.key"}))], 2);
}

#[test]
fn public_keys_and_sources_are_readable() {
    let home = Sandbox::new(json!([]));
    check(&home, SAFE_FILES.iter().map(|file| tool("Read", json!({"file_path": file}))), 0);
    // 쓰거나 이름만 보는 도구는 본문을 내지 않는다.
    check(&home, ["Write", "Glob"].map(|name| tool(name, json!({"file_path": "server.key", "path": "server.key"}))), 0);
    check(&home, [tool("Grep", json!({"pattern": "server.key", "path": "src"}))], 0);
    check(&home, [tool("Read", json!({"file_path": 3})), tool("Read", json!([])), tool("Bash", json!({"command": null}))], 0);
}

#[test]
fn shell_reads_are_denied() {
    let home = Sandbox::new(json!([]));
    check(&home, READS.iter().map(|(name, command)| tool(name, json!({"command": command}))), 2);
    check(&home, ["bash", "shell", "exec_command", "run_command", "run_terminal_cmd"].map(|name| tool(name, json!({"cmd": ["cat", "server.key"]}))), 2);
}

#[test]
fn shell_metadata_and_public_keys_pass() {
    let home = Sandbox::new(json!([]));
    check(&home, ALLOWED.iter().map(|(name, command)| tool(name, json!({"command": command}))), 0);
}

/// 종료 코드를 읽는 호스트에도, 출력의 JSON 을 읽는 호스트에도 같은 사유가 간다.
#[test]
fn every_host_gets_the_reason_both_ways() {
    let home = Sandbox::new(json!([]));
    let calls = [
        ("claude", tool("Read", json!({"file_path": "id_rsa"})), "/hookSpecificOutput/permissionDecisionReason", Some("/hookSpecificOutput/permissionDecision")),
        ("codex", tool("exec_command", json!({"cmd": "cat id_rsa"})), "/hookSpecificOutput/permissionDecisionReason", Some("/hookSpecificOutput/permissionDecision")),
        ("antigravity", json!({"conversationId": "s", "toolCall": {"name": "view_file", "args": {"AbsolutePath": "/srv/id_rsa"}}}), "/reason", Some("/decision")),
        ("antigravity", json!({"conversationId": "s", "toolCall": {"name": "run_command", "args": {"CommandLine": "type id_rsa"}}}), "/reason", Some("/decision")),
        ("opencode", json!({"sessionID": "s", "tool": "read", "input": {"filePath": "id_rsa"}}), "/block", None),
        ("grok", json!({"sessionId": "s", "toolName": "read_file", "toolInput": {"path": "id_rsa"}}), "/hookSpecificOutput/permissionDecisionReason", Some("/hookSpecificOutput/permissionDecision")),
    ];
    for (host, input, field, decision) in calls {
        // 작업자도, JS 로 되돌린 세션도 막는다.
        for set in [&[][..], &[("DUALTRACK_CODEX", "1")], &[("DOTSKILLS_HOOK_ENGINE", "js")]] {
            let out = call(&home, host, &input, set);
            assert_eq!(out.status.code(), Some(2), "{host} {input}");
            let answer: Value = serde_json::from_slice(&out.stdout).unwrap();
            // OpenCode 는 결정 칸이 따로 없고 `block` 에 적힌 사유가 곧 거부다.
            if let Some(decision) = decision {
                assert_eq!(answer.pointer(decision).and_then(Value::as_str), Some("deny"), "{host}: {answer}");
            }
            let reason = answer.pointer(field).and_then(Value::as_str).unwrap_or_else(|| panic!("{host}: {answer}"));
            assert!(reason.contains("private key") && reason.contains(".pub"), "{reason}");
            assert!(String::from_utf8_lossy(&out.stderr).contains(reason), "{host}");
            assert!(!reason.contains("id_rsa"), "경로를 되풀이하지 않는다");
        }
    }
    assert!(!home.state().exists(), "막은 호출은 상태를 남기지 않는다");
}

#[test]
fn the_reason_follows_the_language() {
    let home = Sandbox::new(json!([]));
    let input = tool("Read", json!({"file_path": "server.key"}));
    for (set, korean) in [
        (&[][..], false),
        (&[("LANG", "en_US.UTF-8")], false),
        (&[("LANG", "ko_KR.UTF-8")], true),
        (&[("LC_ALL", "ko_KR.UTF-8")], true),
        (&[("DOTSKILLS_LANG", "ko")], true),
        (&[("DOTSKILLS_LANG", "KO-kr"), ("LANG", "en_US.UTF-8")], true),
        (&[("DOTSKILLS_LANG", "en"), ("LANG", "ko_KR.UTF-8"), ("LC_ALL", "ko_KR.UTF-8")], false),
    ] {
        let out = call(&home, "claude", &input, set);
        let reason = String::from_utf8_lossy(&out.stderr).into_owned();
        assert_eq!(out.status.code(), Some(2));
        assert_eq!(reason.contains("개인키"), korean, "{set:?}: {reason}");
        assert!(reason.contains(".pub"), "{reason}");
    }
}
