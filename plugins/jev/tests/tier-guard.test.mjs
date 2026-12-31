import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkToolDispatch, saveTierRecord, tierRecordFile } from "../scripts/tier-guard.mjs";
import { HOOK, JEV_CLI, runHook } from "./support/tier-guard-env.mjs";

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
