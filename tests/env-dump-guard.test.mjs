// 환경변수 값을 그대로 찍는 명령은 다섯 호스트에서 막고, 존재 확인과 보통 명령은 하나도 막지 않는다.
// BLOCKED·ALLOWED 는 한 줄에 JSON 하나다. 엔진의 시험(engine/tests/workflow/hook_differential.rs)이 이 파일에서 같은 목록을 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpsEnv, GUIDANCE } from "../plugins/decision-memory/lib/env-dump.mjs";

const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const PRETOOL = at("plugins/decision-memory/hooks-handlers/on-pretool.mjs"), BRIDGE = at("scripts/hook-bridge.mjs"), HOOKS = at("plugins/decision-memory/hooks/hooks.json");

const BLOCKED = [
  ["Bash", "env"],
  ["Bash", "  printenv  "],
  ["Bash", "/usr/bin/env"],
  ["Bash", "env -0"],
  ["Bash", "env FOO=1"],
  ["Bash", "sudo env"],
  ["Bash", "cd app && env"],
  ["Bash", "env | sort"],
  ["Bash", "env | sort | head -50"],
  ["Bash", "env |\n sort"],
  ["Bash", "env 2>/dev/null"],
  ["Bash", "env > env.txt"],
  ["Bash", "env | grep -i token"],
  ["Bash", "env | grep -i key"],
  ["Bash", "env | grep OPENAI"],
  ["Bash", "env | grep -E 'NODE|AWS_'"],
  ["Bash", "env | grep -v PATH"],
  ["Bash", "env | grep ="],
  ["Bash", "env | cut -d= -f2"],
  ["Bash", "env | awk -F= '{print $2}'"],
  ["Bash", "(env)"],
  ["Bash", "{ env; }"],
  ["Bash", "if true; then printenv; fi"],
  ["Bash", "bash -lc 'env'"],
  ["Bash", "bash -c \"printenv | sort\""],
  ["Bash", "printenv OPENAI_API_KEY"],
  ["Bash", "env printenv GH_TOKEN"],
  ["Bash", "echo $OPENAI_API_KEY"],
  ["Bash", "echo \"key: ${ANTHROPIC_API_KEY}\""],
  ["Bash", "echo ${DB_PASSWORD:-none}"],
  ["Bash", "printf '%s\\n' \"$AWS_SECRET_ACCESS_KEY\""],
  ["Bash", "echo $GITHUB_TOKEN | cat"],
  ["Bash", "echo $GITHUB_TOKEN | base64"],
  ["Bash", "echo \"$NPM_TOKEN\" >&2"],
  ["Bash", "echo $(printenv SSH_PRIVATE_KEY)"],
  ["Bash", "echo \"$(env)\""],
  ["Bash", "cat <<'EOF' > a.txt\nhello\nEOF\nenv"],
  ["Bash", "powershell -NoProfile -Command \"Get-ChildItem Env:\""],
  ["Bash", "Get-ChildItem Env: | Out-String"],
  ["PowerShell", "Get-ChildItem Env:"],
  ["PowerShell", "gci env:"],
  ["PowerShell", "dir env:"],
  ["PowerShell", "ls env:"],
  ["PowerShell", "Get-ChildItem -Path Env:\\"],
  ["PowerShell", "Get-ChildItem 'Env:*'"],
  ["PowerShell", "Get-ChildItem Env:*KEY*"],
  ["PowerShell", "Get-Item Env:OPENAI_API_KEY"],
  ["PowerShell", "Get-Content Env:GITHUB_TOKEN"],
  ["PowerShell", "gci env: | Sort-Object Name"],
  ["PowerShell", "gci env: | Format-Table -AutoSize"],
  ["PowerShell", "gci env: | Select-Object Name, Value"],
  ["PowerShell", "gci env: | Where-Object { $_.Name -like '*TOKEN*' }"],
  ["PowerShell", "gci env: | Where-Object { $_.Name -match 'KEY|SECRET' } | Format-List"],
  ["PowerShell", "gci env: | ForEach-Object { \"$($_.Name)=$($_.Value)\" }"],
  ["PowerShell", "if ($true) { gci env: }"],
  ["PowerShell", "(Get-ChildItem Env:)"],
  ["PowerShell", "[Environment]::GetEnvironmentVariables()"],
  ["PowerShell", "[System.Environment]::GetEnvironmentVariables('User')"],
  ["PowerShell", "[Environment]::GetEnvironmentVariables().GetEnumerator() | Sort-Object Name"],
  ["PowerShell", "[Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'User')"],
  ["PowerShell", "$env:OPENAI_API_KEY"],
  ["PowerShell", "echo $env:OPENAI_API_KEY"],
  ["PowerShell", "Write-Output \"token=$env:GITHUB_TOKEN\""],
  ["PowerShell", "Write-Host ${env:DB_PASSWORD}"],
  ["PowerShell", "Write-Host \"$($env:CLIENT_SECRET_ID)\""],
  ["PowerShell", "Write-Output \"$env:NPM_TOKEN.Length\""],
  ["shell", ["bash", "-lc", "env | sort"]],
  ["shell", ["printenv"]],
  ["exec_command", "env"],
];

const ALLOWED = [
  ["Bash", "env NODE_ENV=test npm test"],
  ["Bash", "env -u CI FOO=1 cargo test --locked"],
  ["Bash", "env -i bash --noprofile"],
  ["Bash", "env --help"],
  ["Bash", "/usr/bin/env node scripts/test-all.mjs"],
  ["Bash", "NODE_ENV=test npm run build"],
  ["Bash", "GITHUB_TOKEN=$GH_TOKEN gh release list"],
  ["Bash", "printenv PATH"],
  ["Bash", "printenv NODE_ENV"],
  ["Bash", "env | cut -d= -f1 | sort"],
  ["Bash", "env | cut -d '=' -f 1"],
  ["Bash", "env | sort | cut -d= -f1"],
  ["Bash", "env | sed 's/=.*//'"],
  ["Bash", "env | sed 's/=.*/=***/' | grep KEY"],
  ["Bash", "env | awk -F= '{print $1}'"],
  ["Bash", "env | grep -c ''"],
  ["Bash", "env | grep -q OPENAI_API_KEY && echo set"],
  ["Bash", "if env | grep -q '^GH_TOKEN='; then echo set; fi"],
  ["Bash", "env | grep -o '^[^=]*'"],
  ["Bash", "env | grep '^PATH='"],
  ["Bash", "env | grep -i node"],
  ["Bash", "env | grep -iE 'cargo|rust'"],
  ["Bash", "env | wc -l"],
  ["Bash", "env > /dev/null"],
  ["Bash", "(env) | wc -l"],
  ["Bash", "before=$(env)"],
  ["Bash", "[ -n \"$OPENAI_API_KEY\" ] && echo set || echo missing"],
  ["Bash", "if [ -z \"$GH_TOKEN\" ]; then echo 'GH_TOKEN is missing'; fi"],
  ["Bash", "echo ${OPENAI_API_KEY:+set}"],
  ["Bash", "echo \"${#OPENAI_API_KEY}\""],
  ["Bash", "echo \"${OPENAI_API_KEY:0:4}...\""],
  ["Bash", "echo '$OPENAI_API_KEY'"],
  ["Bash", "echo \"set \\$OPENAI_API_KEY first\""],
  ["Bash", "echo \"$GH_TOKEN\" | gh auth login --with-token"],
  ["Bash", "printf '%s' \"$DOCKER_PASSWORD\" | docker login -u me --password-stdin"],
  ["Bash", "echo \"//registry.npmjs.org/:_authToken=$NPM_TOKEN\" > .npmrc"],
  ["Bash", "echo \"$API_TOKEN\" | sha256sum"],
  ["Bash", "curl -H \"Authorization: Bearer $API_TOKEN\" https://example.com"],
  ["Bash", "echo $HOME $PATH $MAX_TOKENS"],
  ["Bash", "echo env"],
  ["Bash", "echo \"run printenv\""],
  ["Bash", "git commit -m 'block env and printenv'"],
  ["Bash", "git commit -m \"$(cat <<'EOF'\nfix: don't print\n\nenv\nprintenv\nEOF\n)\""],
  ["Bash", "cat > notes.md <<'EOF'\nenv\nprintenv\necho $GH_TOKEN\nEOF"],
  ["Bash", "grep -rn env src | head"],
  ["Bash", "rg 'process.env' --glob '*.mjs'"],
  ["Bash", "cat .env.example"],
  ["Bash", "ls env/"],
  ["Bash", "./scripts/env"],
  ["Bash", "which env; command -v printenv; type env"],
  ["Bash", "conda env list"],
  ["Bash", "docker run --rm alpine env"],
  ["Bash", "git status && npm run env # env"],
  ["Bash", "find . -name env -exec ls {} \\;"],
  ["Bash", "for x in env printenv; do which $x; done"],
  ["Bash", "node -e \"console.log(Object.keys(process.env))\""],
  ["PowerShell", "Test-Path Env:FOO"],
  ["PowerShell", "Test-Path Env:OPENAI_API_KEY"],
  ["PowerShell", "Get-ChildItem Env: | Select-Object Name"],
  ["PowerShell", "gci env: | select -ExpandProperty Name"],
  ["PowerShell", "Get-ChildItem Env: | Where-Object Name -like 'DOTSKILLS*' | Select-Object -Property Name"],
  ["PowerShell", "Get-ChildItem Env: |\n  Sort-Object Name |\n  Select-Object Name"],
  ["PowerShell", "(Get-ChildItem Env:).Name"],
  ["PowerShell", "(gci env:).Count"],
  ["PowerShell", "Get-ChildItem Env: -Name"],
  ["PowerShell", "gci env: | ForEach-Object { $_.Name }"],
  ["PowerShell", "gci env: | % Name"],
  ["PowerShell", "gci env: | ForEach-Object { \"$($_.Name) $($_.Value.Length)\" }"],
  ["PowerShell", "gci env: | Where-Object { $_.Name -like 'NODE*' }"],
  ["PowerShell", "Get-ChildItem Env:PATH"],
  ["PowerShell", "gci env:CARGO*"],
  ["PowerShell", "$saved = Get-ChildItem Env:"],
  ["PowerShell", "if ($env:FOO) { 'set' }"],
  ["PowerShell", "if ($env:OPENAI_API_KEY) { 'set' } else { 'missing' }"],
  ["PowerShell", "if($env:OPENAI_API_KEY){'set'}"],
  ["PowerShell", "$env:FOO='bar'; npm test"],
  ["PowerShell", "$env:GITHUB_TOKEN = 'x'; gh pr list"],
  ["PowerShell", "$env:GITHUB_TOKEN='x'"],
  ["PowerShell", "$env:CARGO_TARGET_DIR='D:\\temp\\t'; cargo test --locked"],
  ["PowerShell", "$env:OPENAI_API_KEY.Length"],
  ["PowerShell", "[bool]$env:OPENAI_API_KEY"],
  ["PowerShell", "$null -ne $env:OPENAI_API_KEY"],
  ["PowerShell", "Write-Output ($env:OPENAI_API_KEY -ne $null)"],
  ["PowerShell", "Write-Output \"length: $($env:OPENAI_API_KEY.Length)\""],
  ["PowerShell", "Write-Host \"set: $([bool]$env:OPENAI_API_KEY)\""],
  ["PowerShell", "Write-Output $env:PATH"],
  ["PowerShell", "echo \"`$env:OPENAI_API_KEY is required\""],
  ["PowerShell", "echo '$env:OPENAI_API_KEY'"],
  ["PowerShell", "$env:GITHUB_TOKEN | gh auth login --with-token"],
  ["PowerShell", "[Environment]::GetEnvironmentVariables().Keys"],
  ["PowerShell", "[Environment]::GetEnvironmentVariable('PATH', 'User')"],
  ["PowerShell", "[bool][Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'User')"],
  ["PowerShell", "git commit -m @'\nenv\nGet-ChildItem Env:\n'@"],
  ["PowerShell", "Get-ChildItem env"],
  ["PowerShell", "Get-Content .env.example"],
  ["shell", ["bash", "-lc", "env FOO=1 npm test"]],
  ["shell", ["git", "commit", "-m", "env; printenv"]],
  ["exec_command", "git status"],
  ["Read", "env"],
];

test("값을 그대로 찍는 명령만 알아본다", () => {
  const wrong = (cases, want) => cases.filter(([tool, command]) => dumpsEnv(tool, { command }) !== want);
  assert.deepEqual(wrong(BLOCKED, true), [], "놓친 명령");
  assert.deepEqual(wrong(ALLOWED, false), [], "잘못 막은 명령");
});

test("읽지 못할 입력과 깊이 겹친 글은 조용히 지나간다", () => {
  for (const input of [undefined, null, {}, { command: 3 }, { command: ["env", 1] }, { command: "" }]) assert.equal(dumpsEnv("Bash", input), false);
  for (const open of ["(", "{", "$(", "\"$(", "`", "'", "<<", ">"]) assert.equal(dumpsEnv("Bash", { command: open.repeat(20_000) }), false, open);
  assert.equal(dumpsEnv("exec_command", { cmd: "env" }), true);
  assert.equal(GUIDANCE.includes("\n"), false);
});

/** 설치된 훅처럼 프로세스로 돌린다. 기록이 없는 빈 홈이라 결정 관문은 말이 없다. */
function fire(t, args, input, more = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "env-dump-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, DOTSKILLS_HOME: home, DM_DB: path.join(home, "m.db"), ...more };
  for (const name of ["DOTSKILLS_SKIP_HOOKS", "GROK_HOOK_EVENT", "DOTSKILLS_HOOK_BRIDGE", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER"]) if (!(name in more)) delete env[name];
  const r = spawnSync(process.execPath, args, { cwd: home, env, encoding: "utf8", input: JSON.stringify({ cwd: home, ...input }) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : {};
}
const denied = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: GUIDANCE } };
const HOSTS = {
  claude: [[PRETOOL], (command) => ({ session_id: "s", tool_name: "Bash", tool_input: { command } }), denied, {}],
  codex: [[PRETOOL], (command) => ({ session_id: "s", tool_name: "exec_command", tool_input: { cmd: command } }), denied, {}],
  antigravity: [[BRIDGE, "antigravity", "PreToolUse", HOOKS], (command) => ({ conversationId: "s", toolCall: { name: "run_command", args: { CommandLine: command } } }), { decision: "deny", reason: GUIDANCE }, {}],
  grok: [[BRIDGE, "grok", "PreToolUse", HOOKS], (command) => ({ sessionId: "s", toolName: "run_terminal_command", toolInput: { command } }), denied, {}],
  opencode: [[BRIDGE, "run", "PreToolUse", HOOKS], (command) => ({ sessionID: "s", tool: "bash", input: { command } }), { context: "", block: GUIDANCE }, { context: "", block: "" }],
};

for (const [host, [args, call, block, pass]] of Object.entries(HOSTS)) test(`${host}: 등록된 훅이 막고, 안전한 명령은 지나간다`, (t) => {
  assert.deepEqual(fire(t, args, call("env | sort")), block);
  assert.deepEqual(fire(t, args, call("echo $OPENAI_API_KEY")), block);
  assert.deepEqual(fire(t, args, call("env NODE_ENV=test npm test")), pass);
  assert.deepEqual(fire(t, args, call("env"), { DOTSKILLS_SKIP_HOOKS: "1" }), {});
});

test("결정을 보지 않는 작업자도 막고, Grok 이 대신 돌린 Claude 등록은 비킨다", async (t) => {
  const [args, call] = HOSTS.claude;
  for (const worker of ["DUALTRACK_CODEX", "BLIND_AUDIT_WORKER"]) assert.deepEqual(fire(t, args, call("printenv"), { [worker]: "1" }), denied);
  assert.deepEqual(fire(t, args, call("printenv"), { GROK_HOOK_EVENT: "PreToolUse" }), {});
  assert.deepEqual(fire(t, args, { ...call("printenv"), source: "poll_event" }), {});
  const { wants } = await import("../plugins/decision-memory/hooks-handlers/on-pretool.mjs");
  assert.deepEqual(["env", "ls env:", "ls"].map((command) => wants({ tool_name: "Bash", tool_input: { command } })), [true, true, false]);
});
