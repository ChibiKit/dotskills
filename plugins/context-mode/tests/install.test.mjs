import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..");
const { installContextModeHooks } = await import(
  pathToFileURL(path.join(ROOT, "scripts", "lib", "context-mode-install.mjs")).href
);

test("OpenCode opencode.json: plugins 배열에 file:/// URI로 등록하고 단수 plugin 키를 정리하며 기존 설정을 보존한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-inst-"));
  try {
    const ocDir = path.join(tmp, ".config", "opencode");
    fs.mkdirSync(ocDir, { recursive: true });
    const cfgPath = path.join(ocDir, "opencode.json");
    const existingPlugin = "file:///C:/existing/plugin";
    fs.writeFileSync(cfgPath, JSON.stringify({
      providers: { ollama: { name: "Ollama" } },
      mcp: { servers: { browse: { type: "local" } } },
      plugins: [existingPlugin],
      plugin: ["context-mode"],
    }, null, 2) + "\n", "utf8");

    const res = installContextModeHooks({
      root: ROOT,
      home: tmp,
      env: { OPENCODE_CONFIG_DIR: ocDir },
      dry: false,
    });
    assert.equal(res.ok, true);

    const updated = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const expectedUri = pathToFileURL(path.join(ocDir, "plugins", "context-mode")).href;
    assert.deepEqual(updated.plugins, [existingPlugin, expectedUri]);
    assert.equal("plugin" in updated, false);
    assert.deepEqual(updated.providers, { ollama: { name: "Ollama" } });
    assert.deepEqual(updated.mcp, { servers: { browse: { type: "local" } } });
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
    assert.equal(installContextModeHooks(opts).ok, true);
    // 2회 실행해도 중복 등록되지 않아야 한다
    assert.equal(installContextModeHooks(opts).ok, true);

    for (const dir of [homeCodex, envCodex]) {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, "hooks.json"), "utf8"));
      const post = parsed.hooks.PostToolUse;
      const pre = parsed.hooks.PreToolUse;
      assert.equal(post.length, 3);
      assert.deepEqual(post[0], existingHook);
      assert.match(post[1].hooks[0].command, /context-mode\/hooks-handlers\/on-post-tool\.mjs" --host codex$/);
      assert.match(post[2].hooks[0].command, /context-mode\/hooks-handlers\/on-opencode-model-sync\.mjs"$/);
      assert.equal(pre.length, 1);
      assert.match(pre[0].hooks[0].command, /context-mode\/hooks-handlers\/on-opencode-model-sync\.mjs"$/);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
