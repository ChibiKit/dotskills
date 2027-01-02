import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

import { HostConfigPatch } from "../../../scripts/lib/host-config-patch.mjs";
import { stageOpenCode } from "../../../scripts/lib/hook-files.mjs";

function installOpenCode(options) {
  const configs = new HostConfigPatch();
  const finish = stageOpenCode({ configs, file: path.join(options.env.OPENCODE_CONFIG_DIR, "opencode.json") });
  const result = installContextModeHooks({ ...options, configs });
  finish();
  assert.ok(configs.commit().ok);
  return result;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..");
const { installContextModeHooks } = await import(
  pathToFileURL(path.join(ROOT, "scripts", "lib", "context-mode-install.mjs")).href
);

/** 엔진이 있어야 훅을 등록한다. 등록만 보므로 빈 파일이면 된다. */
function fakeEngine(home) {
  const file = path.join(home, ".dotskills", "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file.replaceAll("\\", "/");
}

test("OpenCode migrates plugins to plugin and keeps existing entries", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-inst-"));
  try {
    const engine = fakeEngine(tmp), ocDir = path.join(tmp, ".config", "opencode");
    fs.mkdirSync(ocDir, { recursive: true });
    const cfgPath = path.join(ocDir, "opencode.json");
    const existingPlugin = "file:///C:/existing/plugin";
    fs.writeFileSync(cfgPath, JSON.stringify({
      providers: { ollama: { name: "Ollama" } },
      mcp: { servers: { browse: { type: "local" } } },
      plugins: [existingPlugin],
      plugin: ["context-mode"],
    }, null, 2) + "\n", "utf8");

    const res = installOpenCode({
      root: ROOT,
      home: tmp,
      env: { OPENCODE_CONFIG_DIR: ocDir },
      dry: false,
    });
    assert.equal(res.ok, true);

    const updated = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const expectedUri = pathToFileURL(path.join(ocDir, "plugins", "context-mode")).href;
    assert.deepEqual(updated.plugin, [existingPlugin, expectedUri]);
    assert.equal("plugins" in updated, false);
    assert.deepEqual(updated.providers, { ollama: { name: "Ollama" } });
    assert.deepEqual(updated.mcp, { servers: { browse: { type: "local" } } });
    assert.ok(fs.readFileSync(path.join(ocDir, "plugins", "context-mode", "index.js"), "utf8").includes(JSON.stringify(engine)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("OpenCode 플러그인은 상한보다 작은 결과에는 엔진을 띄우지 않고, 상한과 같으면 띄운다", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-oc-"));
  try {
    const ocDir = path.join(tmp, "oc"), engine = fakeEngine(tmp);
    fs.mkdirSync(ocDir, { recursive: true });
    fs.writeFileSync(path.join(ocDir, "opencode.json"), "{}");
    installOpenCode({ root: ROOT, home: tmp, env: { OPENCODE_CONFIG_DIR: ocDir } });
    // 엔진 대신 부른 사실만 남기는 파일로 바꿔 불러온다.
    const file = path.join(ocDir, "plugins", "context-mode", "index.js"), spy = path.join(ocDir, "spy.mjs");
    fs.writeFileSync(spy, "export const calls = [];\nexport const spawnSync = (file, args) => { calls.push([file, ...args]); return { status: 0, stdout: JSON.stringify({ overwriteResult: 'S' }) }; };\n");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"node:child_process"', JSON.stringify(pathToFileURL(spy).href)));
    const { calls } = await import(pathToFileURL(spy).href), { default: plugin } = await import(pathToFileURL(file).href);
    const after = (await plugin({ directory: ocDir }))["tool.execute.after"];
    const run = async output => { const result = { output }; await after({ tool: "bash", args: {} }, result); return result.output; };
    assert.equal((await run("a".repeat(8191))).length, 8191);
    assert.equal(calls.length, 0);
    assert.equal(await run("a".repeat(8192)), "S");
    assert.equal(await run("가".repeat(2731)), "S", "글자 수가 아니라 바이트로 센다");
    assert.deepEqual(calls[0], [engine, "context", "hook", "--host", "opencode"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Codex hooks.json: CODEX_HOME과 ~/.codex 모두에 PostToolUse를 중복 없이 등록하고 기존 훅을 보존한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-codex-"));
  try {
    const homeCodex = path.join(tmp, ".codex");
    const envCodex = path.join(tmp, "orca-codex-home");
    fs.mkdirSync(homeCodex, { recursive: true });
    fs.mkdirSync(envCodex, { recursive: true });

    const existingHook = { hooks: [{ type: "command", command: "C:/Users/example/.orca/agent-hooks/codex-hook.cmd", timeout: 10 }] };
    fs.writeFileSync(path.join(homeCodex, "hooks.json"), JSON.stringify({
      hooks: { PostToolUse: [existingHook] },
    }, null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(envCodex, "hooks.json"), JSON.stringify({
      hooks: { PostToolUse: [existingHook] },
    }, null, 2) + "\n", "utf8");

    const opts = { root: ROOT, home: tmp, env: { CODEX_HOME: envCodex }, dry: false };
    assert.match(installContextModeHooks(opts).notes.join("\n"), /엔진이 아직 없어/);
    assert.ok(!fs.readFileSync(path.join(envCodex, "hooks.json"), "utf8").includes("context hook"), "엔진이 없으면 없는 파일을 부르는 훅을 적지 않는다");
    const engine = fakeEngine(tmp);
    // 옛 판이 적은 node 훅은 그 자리에서 엔진을 부르는 명령으로 바뀐다.
    fs.writeFileSync(path.join(homeCodex, "hooks.json"), JSON.stringify({
      hooks: { PostToolUse: [existingHook, { matcher: "Bash", hooks: [{ type: "command", command: 'node "/old/context-mode/hooks-handlers/on-post-tool.mjs" --host codex' }] }] },
    }));
    fs.rmSync(path.join(envCodex, "hooks.json"));
    fs.writeFileSync(path.join(envCodex, "hooks.json"), JSON.stringify({ hooks: { PostToolUse: [existingHook] } }));
    assert.equal(installContextModeHooks(opts).ok, true);
    // 2회 실행해도 중복 등록되지 않아야 한다
    assert.equal(installContextModeHooks(opts).ok, true);

    for (const dir of [homeCodex, envCodex]) {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, "hooks.json"), "utf8"));
      const post = parsed.hooks.PostToolUse;
      const pre = parsed.hooks.PreToolUse;
      assert.equal(post.length, 3);
      assert.deepEqual(post[0], existingHook);
      assert.equal(post[1].hooks[0].command.replaceAll('"', ""), `${engine} context hook --host codex`);
      assert.match(post[2].hooks[0].command, /context-mode\/hooks-handlers\/on-opencode-model-sync\.mjs"$/);
      assert.equal(pre.length, 1);
      assert.match(pre[0].hooks[0].command, /context-mode\/hooks-handlers\/on-opencode-model-sync\.mjs"$/);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** Git for Windows 의 bash.exe. PATH 의 bash.exe 는 WSL 일 수 있어 쓰지 않는다. 없으면 null. */
function gitBash(env = process.env) {
  if (process.platform !== "win32") return null;
  const { status, stdout } = spawnSync("git", ["--exec-path"], { env, encoding: "utf8", windowsHide: true });
  // <Git>/mingw64/libexec/git-core
  const file = status === 0 ? path.resolve(stdout.trim(), "..", "..", "..", "bin", "bash.exe") : null;
  return file && fs.existsSync(file) ? file : null;
}

const codexPost = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "hooks.json"), "utf8")).hooks.PostToolUse.flatMap((entry) => entry.hooks).map((hook) => hook.command).filter((command) => command.includes("context hook"));

test("옛 판 플러그인 사본이 있어도 Codex 의 결과 요약 훅을 등록하고, 신뢰할 명령으로 돌려준다", () => {
  for (const versions of [["1.44.7"], ["1.44.7", "1.45.0"], []]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-old-"));
    try {
      const codex = path.join(tmp, ".codex");
      fs.mkdirSync(codex);
      fakeEngine(tmp);
      if (versions.length) fs.writeFileSync(path.join(codex, "config.toml"), '[plugins."context-mode@dotskills"]\nenabled = true\n');
      for (const version of versions) {
        const handlers = path.join(codex, "plugins", "cache", "dotskills", "context-mode", version, "hooks-handlers");
        fs.mkdirSync(handlers, { recursive: true });
        if (version === "1.44.7") fs.writeFileSync(path.join(handlers, "on-post-tool.mjs"), "");
      }
      const result = installContextModeHooks({ root: ROOT, home: tmp, env: {}, hosts: ["codex"] });
      const commands = codexPost(codex);
      assert.equal(commands.length, 1, versions.join());
      const all = Object.values(JSON.parse(fs.readFileSync(path.join(codex, "hooks.json"), "utf8")).hooks).flat().flatMap((entry) => entry.hooks).map((hook) => hook.command);
      assert.deepEqual([...result.codexCommands].sort(), [...new Set(all)].sort(), "적은 명령은 모두 신뢰한다");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Git Bash 는 PATH 의 bash.exe 가 아니라 Git 설치 폴더에서 찾고, 없으면 건너뛴다", { skip: process.platform !== "win32" && "Windows 전용" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-bash-"));
  try {
    // WSL 처럼 먼저 잡히지만 우리가 찾는 셸이 아닌 bash.exe
    fs.copyFileSync(path.join(process.env.SystemRoot, "System32", "whoami.exe"), path.join(tmp, "bash.exe"));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"));
    assert.equal(gitBash({ ...env, PATH: tmp }), null, "Git 이 없으면 null");
    const found = gitBash({ ...env, PATH: `${tmp};${process.env.PATH}` });
    assert.equal(found, gitBash());
    if (found) assert.match(spawnSync(found, ["-c", "uname -s"], { encoding: "utf8", windowsHide: true }).stdout, /^(?:MINGW|MSYS)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("빈칸이 든 경로의 엔진 명령을 호스트가 쓰는 셸마다 그대로 실행한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm space (1) "));
  try {
    const engine = fakeEngine(tmp), codex = path.join(tmp, ".codex");
    fs.mkdirSync(codex);
    fs.copyFileSync(process.execPath, engine);
    fs.chmodSync(engine, 0o755);
    installContextModeHooks({ root: ROOT, home: tmp, env: {}, hosts: ["codex"] });
    installContextModeHooks({ root: ROOT, home: tmp, env: {}, hosts: ["codex"] });
    const [command, ...rest] = codexPost(codex);
    assert.deepEqual(rest, [], "다시 설치해도 하나다");
    const line = command.replace(" context hook --host codex", " --version");
    const bash = gitBash();
    const shells = process.platform === "win32"
      ? [["cmd.exe", ["/d", "/s", "/c", `"${line}"`], { windowsVerbatimArguments: true }], ["powershell.exe", ["-NoProfile", "-Command", line]], ...(bash ? [[bash, ["-c", line]]] : [])]
      : [["sh", ["-c", line]]];
    for (const [file, args, options] of shells) {
      const run = spawnSync(file, args, { encoding: "utf8", windowsHide: true, ...options });
      assert.equal(run.stdout.trim(), process.version, `${file}: ${line}\n${run.stderr}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
