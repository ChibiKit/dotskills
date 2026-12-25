import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkToolDispatch, saveTierRecord, tierRecordFile } from "../scripts/tier-guard.mjs";
import { hostlessEnv } from "../../../scripts/lib/hostless-env.mjs";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
// 시험을 띄운 호스트의 표시가 남으면 호스트 자동 판정이 달라진다.
const hostless = hostlessEnv();
for (const key of Object.keys(process.env)) if (!(key in hostless)) delete process.env[key];
const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(HERE, "..", "hooks-handlers", "on-pre-dispatch.mjs");
const JEV_CLI = path.resolve(HERE, "..", "scripts", "jev.mjs");

function runHook(payload, env) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    env,
    encoding: "utf8",
  });
}

test("PreToolUse: 읽기 전용 서브에이전트는 통과하고, ID 없는 구현 에이전트는 차단한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-agent-"));
  const env = { ...process.env, DOTSKILLS_HOME: tmp };
  try {
    const claudeTp = path.join(tmp, ".claude", "projects", "s1.jsonl");
    const readOnly = runHook({
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { subagent_type: "Explore", prompt: "찾아줘" },
    }, env);
    assert.equal(readOnly.status, 0);
    assert.equal(readOnly.stdout.trim(), "", "Explore 는 통과해야 한다");

    const missingId = runHook({
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { subagent_type: "general-purpose", prompt: "구현해줘" },
    }, env);
    assert.equal(missingId.status, 0);
    const denyOut = JSON.parse(missingId.stdout);
    assert.equal(denyOut.hookSpecificOutput?.permissionDecision, "deny");
    assert.match(denyOut.hookSpecificOutput.permissionDecisionReason, /taskId|난이도 조사/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("tierRecord 저장 후 모델·effort 일치 시 통과하고 불일치·손상 시 fail-closed 차단한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-rec-"));
  const prevHome = process.env.DOTSKILLS_HOME;
  process.env.DOTSKILLS_HOME = tmp;
  try {
    fs.writeFileSync(path.join(tmp, "jev-model-cache.json"), JSON.stringify({
      updatedAt: "2026-12-06",
      agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
      openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
    }));
    const spec = path.join(tmp, "spec.md");
    fs.writeFileSync(spec, "tier: heavy\n멀티 모듈 동시성 구현", "utf8");
    const env = { ...process.env, DOTSKILLS_HOME: tmp };

    // 1) jev tier --task t101 로 산정 및 기록
    const res = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", "t101", "--root", tmp, "--state-file", spec], { env, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);

    const claudeTp = path.join(tmp, ".claude", "projects", "s1.jsonl");
    // 2) Agent 모델 일치 → 통과 / 불일치 → 차단
    const okAgent = runHook({
      tool_name: "Agent",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { subagent_type: "general-purpose", prompt: "[t101] 구현", model: "opus" },
    }, env);
    assert.equal(okAgent.stdout.trim(), "", "heavy 등급 opus 모델은 통과");

    const badAgent = runHook({
      tool_name: "Agent",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { subagent_type: "general-purpose", prompt: "[t101] 구현", model: "haiku" },
    }, env);
    assert.equal(JSON.parse(badAgent.stdout).hookSpecificOutput?.permissionDecision, "deny");

    // 3) codex exec: 모델·effort 일치 통과, 불일치 차단
    const okCodex = runHook({
      tool_name: "Bash",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { command: "codex exec --task t101 -m gpt-6.3-astra --effort medium \"fix\"" },
    }, env);
    assert.equal(okCodex.stdout.trim(), "");

    const badCodex = runHook({
      tool_name: "Bash",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { command: "codex exec --task t101 -m gpt-6-luna --effort low \"fix\"" },
    }, env);
    assert.equal(JSON.parse(badCodex.stdout).hookSpecificOutput?.permissionDecision, "deny");

    // 4) worker-start: 기록 있는 --task-id t101 통과, 없는 t999 차단
    assert.equal(checkToolDispatch({
      tool_name: "Bash",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task-id t101 --agent codex" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task-id t999 --agent codex" },
    }, { dotHome: tmp }).deny, true);

    // 5) 기록 파일 손상 시 조용히 통과시키지 않고 fail-closed 차단
    const recFile = tierRecordFile(tmp, { dotHome: tmp });
    fs.writeFileSync(recFile, "{ broken json", "utf8");
    const brokenOut = runHook({
      tool_name: "Agent",
      cwd: tmp,
      transcript_path: claudeTp,
      tool_input: { subagent_type: "general-purpose", prompt: "[t101] 구현", model: "opus" },
    }, env);
    const brokenDeny = JSON.parse(brokenOut.stdout);
    assert.equal(brokenDeny.hookSpecificOutput?.permissionDecision, "deny");
    assert.match(brokenDeny.hookSpecificOutput.permissionDecisionReason, /손상/);
  } finally {
    if (prevHome === undefined) delete process.env.DOTSKILLS_HOME;
    else process.env.DOTSKILLS_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("exemptHosts 설정: opencode 호스트는 난이도 가드를 통과하고, 다른 호스트(claude/미지정)는 차단한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-exempt-"));
  try {
    const baseInput = { subagent_type: "general-purpose", prompt: "구현해줘" };
    // 기본 설정(tier-guard.json)의 exemptHosts: ["opencode"] 적용 (OpenCode execute.before 형식)
    const ocRes = checkToolDispatch({ tool: "agent", input: baseInput, location: { directory: tmp } }, { dotHome: tmp, host: "opencode" });
    assert.equal(ocRes.deny, false);
    assert.equal(ocRes.exempt, true);

    const claudeRes = checkToolDispatch({
      tool_name: "Agent",
      cwd: tmp,
      transcript_path: path.join(tmp, ".claude", "s.jsonl"),
      tool_input: baseInput,
    }, { dotHome: tmp, host: "claude" });
    assert.equal(claudeRes.deny, true);

    // transcript_path 도 Codex 고유 필드도 없는 애매한 입력 -> 호스트 불명 차단
    const ambiguousRes = checkToolDispatch({ tool_name: "Agent", cwd: tmp, tool_input: baseInput }, { dotHome: tmp });
    assert.equal(ambiguousRes.deny, true);
    assert.match(ambiguousRes.reason, /호스트 불명/);

    // 사용자 설정(tier-guard.json)에서 exemptHosts를 비우면 opencode도 차단된다
    fs.writeFileSync(path.join(tmp, "tier-guard.json"), JSON.stringify({ readOnlySubagents: ["Explore"], exemptHosts: [], ttlHours: 12 }));
    const nonExemptRes = checkToolDispatch({ tool: "agent", input: baseInput, location: { directory: tmp } }, { dotHome: tmp, host: "opencode" });
    assert.equal(nonExemptRes.deny, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("호스트 자동 판정(--host 없음): Claude(일반·claude-profiles)·Codex·agy 정상 통과, DOTSKILLS_HOST 위조 및 혼합 입력 차단", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-host-"));
  const envSpoof = { ...process.env, DOTSKILLS_HOME: tmp, DOTSKILLS_HOST: "opencode" };
  try {
    // 1) Claude 일반 및 Orca claude-profiles 경로(--host 없음) -> 일반 명령 통과, 디스패치는 DOTSKILLS_HOST=opencode 여도 차단
    for (const tp of [
      path.join(tmp, ".claude", "projects", "t.jsonl"),
      path.join(tmp, ".orca", "claude-profiles", "acc1", "projects", "t.jsonl"),
    ]) {
      const okCmd = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmp, transcript_path: tp, tool_input: { command: "git status" } }),
        env: envSpoof,
        encoding: "utf8",
      });
      assert.equal(okCmd.stdout.trim(), "", `일반 명령은 통과해야 함: ${tp}`);

      const spoofRes = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmp, transcript_path: tp, tool_input: { command: 'codex exec "implement"' } }),
        env: envSpoof,
        encoding: "utf8",
      });
      assert.equal(JSON.parse(spoofRes.stdout).hookSpecificOutput?.permissionDecision, "deny");
    }

    // 2) Codex (.codex, Orca codex-accounts/rollout, turn_id, CODEX_THREAD_ID/CODEX_HOME 환경, --host 없음) -> 일반 명령 통과, 위조 차단
    const okCodex = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmp, tool_input: { command: "git status" } }),
      env: { ...envSpoof, CODEX_THREAD_ID: "th-1" },
      encoding: "utf8",
    });
    assert.equal(okCodex.stdout.trim(), "");

    const okOrcaCodex = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        turn_id: "01a258c6-43ce-7e32",
        cwd: tmp,
        transcript_path: path.join(tmp, "orca", "codex-accounts", "acc1", "home", "sessions", "2026", "12", "09", "rollout-2026-12-09T12-08-37-x.jsonl"),
        tool_input: { command: "git worktree add ../wt" },
      }),
      env: { ...envSpoof, CODEX_HOME: path.join(tmp, "orca", "codex-accounts", "acc1", "home"), CODEX_MANAGED_BY_NPM: "1" },
      encoding: "utf8",
    });
    assert.equal(okOrcaCodex.stdout.trim(), "", "Orca Codex 워커 일반 셸 명령은 통과해야 함");

    const denyCodex = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmp, transcript_path: path.join(tmp, ".codex", "sessions", "s.jsonl"), tool_input: { command: 'codex exec "implement"' } }),
      env: envSpoof,
      encoding: "utf8",
    });
    assert.equal(JSON.parse(denyCodex.stdout).hookSpecificOutput?.permissionDecision, "deny");

    // 3) 혼합/모순 위조 입력(toolCall + tool_name 또는 claude-profiles + CODEX_THREAD_ID) -> 호스트 불명 차단
    const mixedInput = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        tool_name: "Bash",
        toolCall: { id: "t1", name: "run_command", args: { CommandLine: "git status" } },
        transcriptPath: "/home/u/.gemini/antigravity-cli/t.jsonl",
        cwd: tmp,
      }),
      env: { ...process.env, DOTSKILLS_HOME: tmp },
      encoding: "utf8",
    });
    assert.match(JSON.parse(mixedInput.stdout).hookSpecificOutput.permissionDecisionReason, /호스트 불명/);

    const envMismatch = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        cwd: tmp,
        transcript_path: path.join(tmp, ".orca", "claude-profiles", "p1", "t.jsonl"),
        tool_input: { command: "git status" },
      }),
      env: { ...process.env, DOTSKILLS_HOME: tmp, CODEX_THREAD_ID: "th-spoof" },
      encoding: "utf8",
    });
    assert.match(JSON.parse(envMismatch.stdout).hookSpecificOutput.permissionDecisionReason, /호스트 불명/);

    // 4) Antigravity PreToolUse(--host 없음, 기존 antigravity-cli 및 Orca agy-sessions 경로) 일반 명령 통과, 차단 {"decision":"deny"} 및 기록 일치 통과
    for (const agyTp of [
      "/home/u/.gemini/antigravity-cli/t.jsonl",
      path.join(tmp, "orca", "agy-sessions", "2c0871603228291f1f72ec916e37ef4e", "brain", "c1", "transcript.jsonl"),
    ]) {
      const agyOk = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({
          hookEventName: "PreToolUse",
          toolCall: { id: "t0", name: "run_command", args: { CommandLine: "git status" } },
          transcriptPath: agyTp,
          cwd: tmp,
        }),
        env: envSpoof,
        encoding: "utf8",
      });
      assert.equal(agyOk.stdout.trim(), "", `Antigravity 일반 명령은 통과해야 함: ${agyTp}`);

      const agyDeny = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({
          hookEventName: "PreToolUse",
          toolCall: { id: "t2", name: "run_command", args: { CommandLine: 'codex exec "implement"' } },
          transcriptPath: agyTp,
          cwd: tmp,
        }),
        env: envSpoof,
        encoding: "utf8",
      });
      assert.equal(agyDeny.status, 0);
      const agyOut = JSON.parse(agyDeny.stdout);
      assert.equal(agyOut.decision, "deny");
      assert.match(agyOut.reason, /과제 id/);
    }

    // snake_case 입력에 Orca agy-sessions 경로가 섞이면 모순으로 차단
    const agySnakeMismatch = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        cwd: tmp,
        transcript_path: path.join(tmp, "orca", "agy-sessions", "s1", "transcript.jsonl"),
        tool_input: { command: "git status" },
      }),
      env: { ...process.env, DOTSKILLS_HOME: tmp },
      encoding: "utf8",
    });
    assert.match(JSON.parse(agySnakeMismatch.stdout).hookSpecificOutput.permissionDecisionReason, /호스트 불명/);

    // CODEX_HOME 전역 환경변수가 설정된 Orca 환경에서도 Antigravity/Claude 는 정상 통과하고, CODEX_THREAD_ID 는 모순 차단
    const agyWithCodexHome = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { id: "t4", name: "run_command", args: { CommandLine: "git status" } },
        transcriptPath: path.join(tmp, "orca", "agy-sessions", "s1", "brain", "c1", "transcript_full.jsonl"),
        cwd: tmp,
      }),
      env: { ...envSpoof, CODEX_HOME: path.join(tmp, ".codex") },
      encoding: "utf8",
    });
    assert.equal(agyWithCodexHome.stdout.trim(), "", "CODEX_HOME 이 있어도 Antigravity 일반 명령은 통과해야 함");

    const agyWithCodexThread = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { id: "t5", name: "run_command", args: { CommandLine: "git status" } },
        transcriptPath: path.join(tmp, "orca", "agy-sessions", "s1", "brain", "c1", "transcript_full.jsonl"),
        cwd: tmp,
      }),
      env: { ...envSpoof, CODEX_THREAD_ID: "th-spoof" },
      encoding: "utf8",
    });
    assert.match(JSON.parse(agyWithCodexThread.stdout).reason, /호스트 불명/);

    saveTierRecord({ taskId: "agy-1", cwd: tmp, kind: "tier", tier: "heavy", model: "gpt-5.4", effort: "high", source: "test" }, { dotHome: tmp });
    const agyAllow = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { id: "t3", name: "run_command", args: { CommandLine: 'codex exec -m gpt-5.4 --effort high "taskId: agy-1 implement"' } },
        transcriptPath: "/home/u/.gemini/antigravity-cli/t.jsonl",
        cwd: tmp,
      }),
      env: { ...process.env, DOTSKILLS_HOME: tmp },
      encoding: "utf8",
    });
    assert.equal(agyAllow.status, 0);
    assert.equal(agyAllow.stdout.trim(), "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("tier-guard-install: agy 환경변수·표준 위치(~/.gemini/config)와 Codex hooks.json 자동 탐색·등록 및 실패 보고", async () => {
  const { discoverAgyConfigDirs, installTierGuardHooks } = await import(
    new URL("../../../scripts/lib/tier-guard-install.mjs", import.meta.url).href
  );
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inst-"));
  const customAgy = path.join(tmpHome, "custom-agy");
  fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
  try {
    const dirs = discoverAgyConfigDirs({ home: tmpHome, env: { AGY_CONFIG_DIR: customAgy } });
    assert.ok(dirs.some(d => path.resolve(d) === path.resolve(customAgy)));
    assert.ok(dirs.some(d => d.endsWith(path.join(".gemini", "config"))));

    const repoRoot = path.resolve(HERE, "..", "..", "..");
    const firstRes = installTierGuardHooks({ root: repoRoot, home: tmpHome, env: { AGY_CONFIG_DIR: customAgy }, dry: false });
    assert.equal(firstRes.ok, true);

    for (const d of dirs) {
      const hj = JSON.parse(fs.readFileSync(path.join(d, "hooks.json"), "utf8"));
      const cmd = hj["dotskills-jev-tier-guard"].PreToolUse[0].hooks[0].command;
      assert.match(cmd, /on-pre-dispatch\.mjs/);
      assert.doesNotMatch(cmd, /--host/);
    }
    const ch = JSON.parse(fs.readFileSync(path.join(tmpHome, ".codex", "hooks.json"), "utf8"));
    assert.match(JSON.stringify(ch.hooks.PreToolUse), /on-pre-dispatch\.mjs/);
    assert.doesNotMatch(JSON.stringify(ch.hooks.PreToolUse), /--host/);

    // Codex 플러그인 캐시가 있으면 hooks.json 에 중복 등록하지 않고 기존 중복 항목을 정리한다
    fs.mkdirSync(path.join(tmpHome, ".codex", "plugins", "cache", "dotskills", "jev"), { recursive: true });
    installTierGuardHooks({ root: repoRoot, home: tmpHome, env: { AGY_CONFIG_DIR: customAgy }, dry: false });
    const chDedup = JSON.parse(fs.readFileSync(path.join(tmpHome, ".codex", "hooks.json"), "utf8"));
    assert.doesNotMatch(JSON.stringify(chDedup.hooks.PreToolUse), /jev[\\/]+hooks-handlers[\\/]+on-pre-dispatch\.mjs/);

    // 등록 파일을 지운 상태에서 install 재실행 시 자동 복구 확인
    fs.rmSync(path.join(dirs[0], "hooks.json"));
    fs.rmSync(path.join(tmpHome, ".codex", "hooks.json"));
    const recoverRes = installTierGuardHooks({ root: repoRoot, home: tmpHome, env: { AGY_CONFIG_DIR: customAgy }, dry: false });
    assert.equal(recoverRes.ok, true);
    assert.ok(fs.existsSync(path.join(dirs[0], "hooks.json")));
    assert.ok(fs.existsSync(path.join(tmpHome, ".codex", "hooks.json")));

    // hooks.json 손상 시 ok: false 로 실패 보고 확인
    fs.writeFileSync(path.join(dirs[0], "hooks.json"), "{ broken", "utf8");
    const failRes = installTierGuardHooks({ root: repoRoot, home: tmpHome, env: { AGY_CONFIG_DIR: customAgy }, dry: false });
    assert.equal(failRes.ok, false);

    // agy 바이너리가 PATH 에 있는데 등록 위치를 못 찾으면(home="" / env={}) ok: false 확인
    const binDir = path.join(tmpHome, "bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, process.platform === "win32" ? "agy.cmd" : "agy"), "");
    const noDirRes = installTierGuardHooks({ root: repoRoot, home: "", env: { PATH: binDir }, dry: true });
    assert.equal(noDirRes.ok, false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("worker-start: Claude 워커는 Claude effort 와 비교하고 [1m] 표시는 모델 비교에서 뺀다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-claude-effort-"));
  try {
    const cacheFile = path.join(tmp, "jev-model-cache.json");
    fs.writeFileSync(cacheFile, JSON.stringify({
      updatedAt: new Date().toISOString(),
      agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
      openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
      claude: { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6", fable: "claude-fable-5-2", top: "claude-fable-5-2" },
    }));
    const env = { ...process.env, DOTSKILLS_HOME: tmp, JEV_MODEL_CACHE_FILE: cacheFile, JEV_MODEL_AUTO_REFRESH: "0", TYPESAFE_API_KEY: "", OPENAI_API_KEY: "" };
    for (const [id, tier] of [["std1", "standard"], ["hv1", "heavy"], ["lt1", "light"]]) {
      const r = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", id, "--root", tmp, "--state", `tier: ${tier}`], { env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
    // claudeEffort 가 없던 옛 기록
    saveTierRecord({ taskId: "old1", cwd: tmp, tier: "standard", model: "gpt-6.3-astra", effort: "low", claudeModel: "claude-sonnet-5-6" }, { dotHome: tmp });

    const denied = args => checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: path.join(tmp, ".claude", "projects", "e.jsonl"),
      tool_input: { command: `orca orchestration worker-start ${args}` },
    }, { dotHome: tmp }).deny;

    // standard 는 Codex low / Claude medium 으로 서로 다르다
    assert.equal(denied("--task std1 --agent claude --model claude-sonnet-5-6 --effort medium"), false);
    assert.equal(denied("--task std1 --agent claude --model claude-sonnet-5-6 --effort low"), true);
    assert.equal(denied("--task std1 --agent codex --model gpt-6.3-astra --effort low"), false);
    assert.equal(denied("--task std1 --agent codex --model gpt-6.3-astra --effort medium"), true);
    // light 의 Claude(haiku)에는 정한 effort 가 없다
    assert.equal(denied("--task lt1 --agent claude --model haiku"), false);
    // 컨텍스트 표시가 붙어도 같은 모델이고, 하위 모델·옛 버전은 여전히 막는다
    assert.equal(denied("--task hv1 --agent claude --model opus[1m] --effort medium"), false);
    assert.equal(denied("--task hv1 --agent claude --model 'claude-opus-5-6[1m]' --effort medium"), false);
    assert.equal(denied("--task hv1 --agent claude --model haiku[1m]"), true);
    assert.equal(denied("--task hv1 --agent claude --model claude-opus-4-8[1m]"), true);
    assert.equal(denied("--task hv1 --agent claude --model [1m]"), true);
    // 옛 기록은 종전처럼 effort 로 비교한다
    assert.equal(denied("--task old1 --agent claude --model sonnet --effort low"), false);
    assert.equal(denied("--task old1 --agent claude --model sonnet --effort high"), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("worker-start --retry-of: 산정된 effort 를 적지 않으면 이전 세션 값을 물려받으므로 차단한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-retry-"));
  try {
    const save = (taskId, rec) => saveTierRecord({ taskId, cwd: tmp, model: "gpt-6.3-astra", claudeModel: "claude-opus-5-6", ...rec }, { dotHome: tmp });
    save("up1", { tier: "sol-high", effort: "high", claudeEffort: "high" });
    save("std1", { tier: "standard", effort: "low", claudeModel: "claude-sonnet-5-6", claudeEffort: "medium" });
    save("lt1", { tier: "light", model: "gpt-6-luna", effort: "medium", claudeModel: "claude-haiku-5-5", claudeEffort: null });
    save("sec1", { tier: "security-audit", effort: "high", claudeModel: "claude-fable-5-2", claudeEffort: "high", agyModel: "gemini-4-neon-xhigh" });
    const check = args => checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: path.join(tmp, ".claude", "projects", "r.jsonl"),
      tool_input: { command: `orca orchestration worker-start ${args}` },
    }, { dotHome: tmp });
    const denied = args => check(args).deny;

    assert.match(check("--task up1 --agent claude --retry-of ctx_1").reason ?? "", /--retry-of.*--effort high/);
    assert.equal(denied("--task up1 --agent codex --retry-of=ctx_1"), true);
    assert.equal(denied("--task up1 --retry-of ctx_1"), true);
    assert.equal(denied("--task std1 --agent claude --retry-of ctx_1 --model claude-sonnet-5-6"), true);
    assert.equal(denied("--task sec1 --agent antigravity --retry-of ctx_1"), true);
    // 지시문 속 글자는 옵션으로 치지 않는다
    assert.equal(denied('--task up1 --agent claude --retry-of ctx_1 --spec "다음엔 --effort high 로"'), true);
    assert.equal(denied('--task up1 --agent claude --spec "--retry-of 설명을 고친다"'), false);
    // 따옴표로 감싼 값 사이에 있어도, 옵션과 값을 어떻게 감싸도 놓치지 않는다
    for (const args of [
      '--task "up1" --agent claude --retry-of "ctx_1"',
      "--task 'up1' --agent claude --retry-of 'ctx_1'",
      '--task "up1" --agent claude --retry-of="ctx_1" --spec "a b"',
      '--task up1 --agent claude "--retry-of" ctx_1',
      `--task up1 --agent claude --spec "it's" --retry-of ctx_1 --name 'x y'`,
      '--task up1 --agent claude --spec "큰 \\"따옴표\\" 글" --retry-of ctx_1',
      '--task up1 --agent claude --spec "" --retry-of ctx_1 --name "x"',
      '--task up1 --agent claude --spec "닫지 않은 따옴표 --retry-of ctx_1',
    ]) {
      assert.match(check(args).reason ?? "", /--retry-of/, args);
    }
    assert.equal(denied('--task "up1" --agent "claude" --retry-of "ctx_1" --effort "high"'), false);
    assert.equal(denied('--task "up1" --agent "claude" --retry-of "ctx_1" --effort="medium"'), true);
    assert.equal(denied('--task "up1" --agent "claude" --effort \'high\' --spec "a \\"b\\" c" --retry-of "ctx_1"'), false);
    assert.equal(denied('--task up1 --agent claude --spec "예: \\"--retry-of ctx_1\\" 를 설명"'), false);

    assert.equal(denied("--task up1 --agent claude --retry-of ctx_1 --effort medium"), true);
    assert.equal(denied("--task up1 --agent claude --retry-of ctx_1 --effort high"), false);
    assert.equal(denied("--task up1 --agent claude --retry-of ctx_1 --model opus[1m] --effort high"), false);
    assert.equal(denied("--task std1 --retry-of ctx_1 --effort medium"), false);
    assert.equal(denied("--task std1 --retry-of ctx_1 --effort high"), true);
    assert.equal(denied("--task sec1 --agent codex --retry-of ctx_1 --effort xhigh"), false);
    // Antigravity 는 모델 이름에 강도가 들어 있고, haiku 에는 정한 강도가 없다
    assert.equal(denied("--task sec1 --agent antigravity --retry-of ctx_1 --model gemini-4-neon-xhigh"), false);
    assert.equal(denied("--task lt1 --agent claude --retry-of ctx_1"), false);
    // 새 세션은 종전과 같다
    assert.equal(denied("--task up1 --agent claude"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("보안검수(--security-audit / tier: security-audit): 승급 사다리 없이 최상위 모델을 직배정하고 tier-guard 를 통과한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-secaudit-"));
  try {
    const cacheFile = path.join(tmp, "jev-model-cache.json");
    fs.writeFileSync(cacheFile, JSON.stringify({
      updatedAt: "2026-12-11",
      agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
      openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
      claude: { opus: "claude-opus-4-8", fable: "claude-fable-5-2", top: "claude-fable-5-2" },
    }));
    const spec = path.join(tmp, "sec-spec.md");
    fs.writeFileSync(spec, "백지 보안 검수 요청", "utf8");
    const env = { ...process.env, DOTSKILLS_HOME: tmp, JEV_MODEL_CACHE_FILE: cacheFile, TYPESAFE_API_KEY: "", OPENAI_API_KEY: "" };

    // 1) --security-audit 플래그로 키 없이도 최상위 모델(gpt-6.3-astra high / claude-fable-5-2 high / gemini-4-neon-xhigh) 직배정
    const tierRes = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", "secreview25", "--root", tmp, "--state-file", spec, "--security-audit"], { env, encoding: "utf8" });
    assert.equal(tierRes.status, 0, tierRes.stderr);
    const tierOut = JSON.parse(tierRes.stdout);
    assert.equal(tierOut.tier, "security-audit");
    assert.equal(tierOut.codex.model, "gpt-6.3-astra");
    assert.equal(tierOut.codex.effort, "high");
    assert.equal(tierOut.claude.model, "claude-fable-5-2");
    assert.equal(tierOut.claude.effort, "high");
    assert.equal(tierOut.agy.model, "gemini-4-neon-xhigh");

    const claudeTp = path.join(tmp, ".claude", "projects", "sec.jsonl");
    // 2) worker-start: Codex astra high, Claude fable-5-2 high, Antigravity neon-xhigh 및 명시적 xhigh/max 상향 모두 통과
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent codex --model gpt-6.3-astra --effort high" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent codex --model gpt-6.3-astra --effort max" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent claude --model claude-fable-5-2 --effort high" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent claude --model claude-fable-5-2 --effort xhigh" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent antigravity --model gemini-4-neon-xhigh" },
    }, { dotHome: tmp }).deny, false);
    // 낮은 effort(medium) 는 차단
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent codex --model gpt-6.3-astra --effort medium" },
    }, { dotHome: tmp }).deny, true);

    // --effort max 명시 지정 지원 확인 및 low/medium 명시 거부 확인
    const maxRes = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", "secreview25-max", "--root", tmp, "--state-file", spec, "--security-audit", "--effort", "max"], { env, encoding: "utf8" });
    assert.equal(maxRes.status, 0, maxRes.stderr);
    const maxOut = JSON.parse(maxRes.stdout);
    assert.equal(maxOut.codex.effort, "max");
    assert.equal(maxOut.claude.effort, "max");

    for (const badEffort of ["low", "medium"]) {
      const badRes = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", `secreview25-${badEffort}`, "--root", tmp, "--state-file", spec, "--security-audit", "--effort", badEffort], { env, encoding: "utf8" });
      assert.equal(badRes.status, 2, `expected exit 2 for --effort ${badEffort}`);
      assert.match(badRes.stderr, /high 이상/);
    }
    const badEnvRes = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", "secreview25-envlow", "--root", tmp, "--state-file", spec, "--security-audit"], {
      env: { ...env, JEV_SECURITY_AUDIT_EFFORT: "medium" },
      encoding: "utf8",
    });
    assert.equal(badEnvRes.status, 2);
    assert.match(badEnvRes.stderr, /high 이상/);

    // 3) 하위 모델(sol / haiku)이나 낮은 effort 는 차단
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent codex --model gpt-6.2-sol --effort high" },
    }, { dotHome: tmp }).deny, true);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task secreview25 --agent claude --model haiku" },
    }, { dotHome: tmp }).deny, true);

    // 4) tier: security-audit 명세 선언 + review-tier --security-audit 확인
    const declSpec = path.join(tmp, "decl-sec.md");
    fs.writeFileSync(declSpec, "tier: security-audit\n보안 백지 검사", "utf8");
    const declRes = spawnSync(process.execPath, [JEV_CLI, "tier", "--task", "secreview25-decl", "--root", tmp, "--state-file", declSpec], { env, encoding: "utf8" });
    assert.equal(declRes.status, 0, declRes.stderr);
    assert.equal(JSON.parse(declRes.stdout).tier, "security-audit");

    const revRes = spawnSync(process.execPath, [JEV_CLI, "review-tier", declSpec, "--task", "secreview25-rev", "--root", tmp, "--security-audit"], { env, encoding: "utf8" });
    assert.equal(revRes.status, 0, revRes.stderr);
    const revOut = JSON.parse(revRes.stdout);
    assert.equal(revOut.tier, "xhigh");
    assert.equal(revOut.model, "gemini-4-neon-xhigh");
    assert.equal(revOut.source, "security-audit");

    // 5) 기존 critical(opus) 과제에서도 상위 Claude 모델(claude-fable-5-2) 승격 사용은 허용하고 하위(haiku)는 차단
    saveTierRecord({ taskId: "crit1", cwd: tmp, tier: "critical", model: "gpt-6.2-sol", effort: "high", claudeModel: "opus" }, { dotHome: tmp });
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task crit1 --agent claude --model claude-fable-5-2" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task crit1 --agent claude --model haiku" },
    }, { dotHome: tmp }).deny, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("보안검수(--security-audit) Codex 대체 모델 공식 지정(CLI/환경변수/설정)은 astra 계열만 허용하고 tier-guard 와 정합된다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tg-sec-ovr-"));
  try {
    const cacheFile = path.join(tmp, "jev-model-cache.json");
    fs.writeFileSync(cacheFile, JSON.stringify({
      updatedAt: "2026-12-12",
      agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
      openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
      claude: { opus: "claude-opus-4-8", fable: "claude-fable-5-2", top: "claude-fable-5-2" },
    }));
    const spec = path.join(tmp, "sec.md");
    fs.writeFileSync(spec, "표준 보안 검수", "utf8");
    const env = { ...process.env, DOTSKILLS_HOME: tmp, JEV_MODEL_CACHE_FILE: cacheFile, TYPESAFE_API_KEY: "", OPENAI_API_KEY: "" };
    delete env.JEV_SECURITY_AUDIT_CODEX_MODEL;
    delete env.JEV_MODELS_FILE;

    // 1) --codex-model 로 직전 세대 astra(gpt-6.2-astra) 지정 → 기록(기본 high)·통과, 하위/타 모델 및 낮은 effort 는 차단
    const cliRes = spawnSync(process.execPath, [
      JEV_CLI, "tier", "--task", "sec30-cli", "--root", tmp, "--state-file", spec, "--security-audit", "--codex-model", "gpt-6.2-astra",
    ], { env, encoding: "utf8" });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const cliOut = JSON.parse(cliRes.stdout);
    assert.equal(cliOut.codex.model, "gpt-6.2-astra");
    assert.equal(cliOut.codex.effort, "high");

    const claudeTp = path.join(tmp, ".claude", "projects", "sec.jsonl");
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task sec30-cli --agent codex --model gpt-6.2-astra --effort high" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task sec30-cli --agent codex --model gpt-6.2-astra --effort max" },
    }, { dotHome: tmp }).deny, false);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task sec30-cli --agent codex --model gpt-6.3-astra --effort high" },
    }, { dotHome: tmp }).deny, true);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task sec30-cli --agent codex --model gpt-6.2-sol --effort high" },
    }, { dotHome: tmp }).deny, true);
    assert.equal(checkToolDispatch({
      tool_name: "Bash", cwd: tmp, transcript_path: claudeTp,
      tool_input: { command: "orca orchestration worker-start --task sec30-cli --agent codex --model gpt-6.2-astra --effort low" },
    }, { dotHome: tmp }).deny, true);

    // 2) 하위 계열(sol / luna) 지정 시 거부
    for (const bad of ["gpt-6.2-sol", "gpt-6-luna"]) {
      const badRes = spawnSync(process.execPath, [
        JEV_CLI, "tier", "--task", "sec30-bad", "--root", tmp, "--state-file", spec, "--security-audit", "--codex-model", bad,
      ], { env, encoding: "utf8" });
      assert.notEqual(badRes.status, 0, `${bad} 는 거부되어야 한다`);
      assert.match(badRes.stderr, /astra 계열/);
    }

    // 3) 환경변수 JEV_SECURITY_AUDIT_CODEX_MODEL 지정 확인
    const envRes = spawnSync(process.execPath, [
      JEV_CLI, "tier", "--task", "sec30-env", "--root", tmp, "--state-file", spec, "--security-audit",
    ], { env: { ...env, JEV_SECURITY_AUDIT_CODEX_MODEL: "gpt-6.2-astra" }, encoding: "utf8" });
    assert.equal(envRes.status, 0, envRes.stderr);
    assert.equal(JSON.parse(envRes.stdout).codex.model, "gpt-6.2-astra");

    // 4) 설정 파일(jev-models.json securityAudit.codex) 지정 확인
    const modelsFile = path.join(tmp, "jev-models.json");
    fs.writeFileSync(modelsFile, JSON.stringify({ securityAudit: { codex: "gpt-6.2-astra" } }), "utf8");
    const cfgRes = spawnSync(process.execPath, [
      JEV_CLI, "tier", "--task", "sec30-cfg", "--root", tmp, "--state-file", spec, "--security-audit",
    ], { env: { ...env, JEV_MODELS_FILE: modelsFile }, encoding: "utf8" });
    assert.equal(cfgRes.status, 0, cfgRes.stderr);
    assert.equal(JSON.parse(cfgRes.stdout).codex.model, "gpt-6.2-astra");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
