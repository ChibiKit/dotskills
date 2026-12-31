// node --test plugins/jev/tests/tier-guard-worker.test.mjs
// 설치기 등록과 worker-start·보안검수 검사.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkToolDispatch, saveTierRecord } from "../scripts/tier-guard.mjs";
import { fileURLToPath } from "node:url";
import { JEV_CLI } from "./support/tier-guard-env.mjs";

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

    const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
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
