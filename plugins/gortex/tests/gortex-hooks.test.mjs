import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluatePreTool } from "../hooks-handlers/on-pretool.mjs";
import { handleSessionStart } from "../hooks-handlers/on-session-start.mjs";
import { isRepoTracked } from "../hooks-handlers/gortex-env.mjs";

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(process.env.DOTSKILLS_TEST_TMP || os.tmpdir(), "gortex-hook-"));
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(path.join(home, ".gortex"), { recursive: true });
  fs.writeFileSync(path.join(home, ".gortex", "config.yaml"), `repos:\n  - path: ${repo}\n`);
  const bigLines = Array.from({ length: 450 }, (_, i) => `fn line_${i}() {}`).join("\n") + "\n";
  fs.writeFileSync(path.join(repo, "src", "big.rs"), bigLines);
  fs.writeFileSync(path.join(repo, "src", "small.rs"), "fn ok() {}\n");
  fs.writeFileSync(path.join(repo, "README.md"), bigLines);
  const fakeBin = path.join(root, "gortex.exe");
  fs.writeFileSync(fakeBin, "");
  return { root, repo, home, fakeBin };
}

test("Antigravity: 추적 저장소의 400줄 초과 소스 통읽기는 거부하고 줄 범위/문서/테스트 명령은 허용한다", () => {
  const ctx = makeTempRepo();
  try {
    const opts = { home: ctx.home, gortexBin: ctx.fakeBin, env: { ...process.env } };
    delete opts.env.DOTSKILLS_SKILL_ROUTE;
    delete opts.env.DOTSKILLS_SKIP_GORTEX;

    const denyRead = JSON.parse(evaluatePreTool({
      conversationId: "conv-1",
      cwd: ctx.repo,
      toolCall: { name: "read_file", args: { Path: path.join(ctx.repo, "src", "big.rs") } },
    }, opts));
    assert.equal(denyRead.decision, "deny");
    assert.match(denyRead.reason, /450줄/);

    const allowRanged = JSON.parse(evaluatePreTool({
      conversationId: "conv-1",
      cwd: ctx.repo,
      toolCall: { name: "read_file", args: { Path: path.join(ctx.repo, "src", "big.rs"), StartLine: 1, EndLine: 60 } },
    }, opts));
    assert.equal(allowRanged.decision, "allow");

    const allowDoc = JSON.parse(evaluatePreTool({
      conversationId: "conv-1",
      cwd: ctx.repo,
      toolCall: { name: "read_file", args: { Path: path.join(ctx.repo, "README.md") } },
    }, opts));
    assert.equal(allowDoc.decision, "allow");

    const denyCat = JSON.parse(evaluatePreTool({
      conversationId: "conv-1",
      cwd: ctx.repo,
      toolCall: { name: "run_command", args: { CommandLine: "cat src/big.rs" } },
    }, opts));
    assert.equal(denyCat.decision, "deny");

    const allowCargo = JSON.parse(evaluatePreTool({
      conversationId: "conv-1",
      cwd: ctx.repo,
      toolCall: { name: "run_command", args: { CommandLine: "cargo test -p acmeapp-core" } },
    }, opts));
    assert.equal(allowCargo.decision, "allow");
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("Claude/Codex: Grep 1회 soft 안내, >400줄 Read 거부, 미추적 저장소는 통과", () => {
  const ctx = makeTempRepo();
  try {
    const stateDir = path.join(ctx.root, "state");
    const opts = { home: ctx.home, gortexBin: ctx.fakeBin, env: { DOTSKILLS_STATE_DIR: stateDir } };

    const denyClaude = JSON.parse(evaluatePreTool({
      session_id: "sess-1",
      cwd: ctx.repo,
      tool_name: "Read",
      tool_input: { file_path: path.join(ctx.repo, "src", "big.rs") },
    }, opts));
    assert.equal(denyClaude.hookSpecificOutput.permissionDecision, "deny");

    const advise1 = JSON.parse(evaluatePreTool({
      session_id: "sess-1",
      cwd: ctx.repo,
      tool_name: "Grep",
      tool_input: { pattern: "line_1" },
    }, opts));
    assert.match(advise1.hookSpecificOutput.additionalContext, /Gortex 참고/);

    const advise2 = evaluatePreTool({
      session_id: "sess-1",
      cwd: ctx.repo,
      tool_name: "Grep",
      tool_input: { pattern: "line_2" },
    }, opts);
    assert.equal(advise2, "");

    const untracked = evaluatePreTool({
      session_id: "sess-1",
      cwd: ctx.repo,
      tool_name: "Read",
      tool_input: { file_path: path.join(ctx.repo, "src", "big.rs") },
    }, { home: ctx.home, gortexBin: ctx.fakeBin, env: { DOTSKILLS_GORTEX_TRACKED: "0" } });
    assert.equal(untracked, "");
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("SessionStart: Antigravity 와 Claude 포맷을 구분해 반환한다", () => {
  const ctx = makeTempRepo();
  try {
    const env = { DOTSKILLS_GORTEX_NO_SPAWN: "1" };
    const agy = JSON.parse(handleSessionStart({
      conversationId: "conv-1",
      workspacePaths: [ctx.repo],
    }, { home: ctx.home, gortexBin: ctx.fakeBin, env }));
    assert.match(agy.injectSteps[0].systemMessage.systemMessage, /Gortex/);

    const claude = JSON.parse(handleSessionStart({
      session_id: "s1",
      cwd: ctx.repo,
    }, { home: ctx.home, gortexBin: ctx.fakeBin, env }));
    assert.equal(claude.hookSpecificOutput.hookEventName, "SessionStart");
    assert.match(claude.hookSpecificOutput.additionalContext, /Gortex/);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("SessionStart: 디스크 opt-out 이 있으면 환경변수가 없어도 --track 을 부르지 않는다", () => {
  const ctx = makeTempRepo();
  try {
    fs.writeFileSync(path.join(ctx.home, ".gortex", "config.yaml"), "repos: []\n");
    // 빈 .git 은 등록 대상이 아니다. git 이 인정하는 모양이어야 끄기 설정만으로 결과가 갈린다.
    for (const name of ["objects", "refs"]) fs.mkdirSync(path.join(ctx.repo, ".git", name));
    fs.writeFileSync(path.join(ctx.repo, ".git", "HEAD"), "ref: refs/heads/main\n");
    const dotHome = path.join(ctx.root, "dot");
    const trackCalls = (files, { dir = dotHome, env = { DOTSKILLS_HOME: dotHome } } = {}) => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
      const calls = [];
      const spawn = (_bin, args) => { calls.push(args); return { on() {}, unref() {} }; };
      handleSessionStart({ session_id: "s1", cwd: ctx.repo }, {
        home: ctx.home, gortexBin: ctx.fakeBin, spawn, env: { GORTEX_HOME: path.join(ctx.home, ".gortex"), ...env },
      });
      return calls.filter((args) => args.includes("--track")).length;
    };

    for (const text of ["0", "off", "false", " OFF\r\n", "\ufeffFalse\n"]) {
      assert.equal(trackCalls({ "gortex-auto-track": text }), 0, JSON.stringify(text));
    }
    for (const text of ['{"autoTrack":false}', '\ufeff{"autoTrack":false}\n']) {
      assert.equal(trackCalls({ "gortex-config.json": text }), 0, text);
    }
    assert.equal(trackCalls({ "gortex-auto-track": "1", "gortex-config.json": '{"autoTrack":false}' }), 0);
    // DOTSKILLS_HOME 이 없으면 홈의 .dotskills 를 본다.
    assert.equal(trackCalls({ "gortex-auto-track": "0" }, { dir: path.join(ctx.home, ".dotskills"), env: {} }), 0);
    assert.equal(trackCalls({}, { env: { DOTSKILLS_HOME: dotHome, DOTSKILLS_GORTEX_AUTO_TRACK: "0" } }), 0);

    assert.equal(trackCalls({}), 1);
    for (const text of ["", "1", "on", "offline"]) {
      assert.equal(trackCalls({ "gortex-auto-track": text }), 1, JSON.stringify(text));
    }
    for (const text of ["{", "null", "{}", '{"autoTrack":true}', '{"autoTrack":"false"}']) {
      assert.equal(trackCalls({ "gortex-config.json": text }), 1, text);
    }
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("옆 폴더에 만든 연결된 작업 트리는 본 저장소의 추적 여부를 따른다", () => {
  const ctx = makeTempRepo();
  try {
    const linked = (parent, name) => {
      const tree = path.join(ctx.root, name), gitDir = path.join(parent, ".git", "worktrees", name);
      fs.mkdirSync(tree);
      fs.mkdirSync(gitDir, { recursive: true });
      fs.writeFileSync(path.join(gitDir, "commondir"), "../..\n");
      fs.writeFileSync(path.join(tree, ".git"), `gitdir: ${gitDir.split(path.sep).join("/")}\n`);
      return tree;
    };
    const opts = { home: ctx.home, env: {} };
    assert.equal(isRepoTracked(linked(ctx.repo, "tree-of-tracked"), opts), true);
    assert.equal(isRepoTracked(linked(path.join(ctx.root, "other"), "tree-of-other"), opts), false);
    // 서브모듈의 .git 도 파일이지만 작업 트리가 아니다.
    const submodule = path.join(ctx.root, "submodule");
    fs.mkdirSync(submodule);
    fs.mkdirSync(path.join(ctx.repo, ".git", "modules", "sub"), { recursive: true });
    fs.writeFileSync(path.join(submodule, ".git"), "gitdir: ../repo/.git/modules/sub\n");
    assert.equal(isRepoTracked(submodule, opts), false);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});
