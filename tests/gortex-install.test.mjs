import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installGortex, parseChecksums, releaseAssetName, upsertCodexTomlMcp } from "../scripts/lib/gortex-install.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeHome(name) {
  const base = process.env.DOTSKILLS_TEST_TMP || os.tmpdir();
  const dir = path.join(base, `gortex-inst-${name}-${process.pid}-${Date.now()}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("checksums.txt 파서와 자산 이름 매핑", () => {
  const hash = "fb39300379b9c60b4e31a54659e9e379aab343ddc16c714ae385a3f94c70a34b";
  const text = `${hash}  gortex_windows_amd64.zip\n` +
    "0".repeat(64) + "  gortex_linux_amd64.tar.gz\n";
  assert.equal(parseChecksums(text, "gortex_windows_amd64.zip"), hash);
  assert.equal(parseChecksums(text, "missing.zip"), null);
  assert.equal(releaseAssetName("win32", "x64"), "gortex_windows_amd64.zip");
  assert.equal(releaseAssetName("darwin", "arm64"), "gortex_darwin_arm64.tar.gz");
  assert.equal(releaseAssetName("linux", "x64"), "gortex_linux_amd64.tar.gz");
});

test("비-Orca 클린 홈에 Antigravity·Claude·Codex MCP 와 훅을 새로 설치한다", () => {
  const home = makeHome("clean");
  try {
    const fakeBin = path.join(home, "seed", "gortex.exe");
    fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
    fs.writeFileSync(fakeBin, "binary");

    const res = installGortex({
      root: ROOT,
      home,
      dotHome: path.join(home, ".dotskills"),
      env: { ...hostlessEnv(), DOTSKILLS_GORTEX_BIN: fakeBin },
      skipDownload: true,
    });
    assert.equal(res.ok, true);

    const agyHooks = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "hooks.json"), "utf8"));
    assert.ok(agyHooks["dotskills-gortex"].SessionStart.length === 1);
    assert.ok(agyHooks["dotskills-gortex"].PreToolUse.length === 1);
    assert.ok(fs.existsSync(path.join(home, ".gemini", "config", "skills", "gortex", "SKILL.md")));

    const agyMcp = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"));
    assert.deepEqual(agyMcp.mcpServers.gortex.args, ["mcp", "--tools", "compact"]);

    const claudeJson = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(claudeJson.mcpServers.gortex.type, "stdio");

    const codexToml = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.match(codexToml, /\[mcp_servers\.gortex\]/);
    assert.match(codexToml, /GORTEX_TOOLS = "compact"/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Orca 환경 홈: 기존 orca-status 훅과 기존 MCP·Codex 훅 신뢰 상태를 보존하며 중복 없이 병합한다", () => {
  const home = makeHome("orca");
  try {
    const agyDir = path.join(home, ".gemini", "config");
    fs.mkdirSync(agyDir, { recursive: true });
    fs.writeFileSync(path.join(agyDir, "hooks.json"), JSON.stringify({
      "orca-status": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "orca.cmd" }] }] },
    }, null, 2));
    fs.writeFileSync(path.join(agyDir, "mcp_config.json"), JSON.stringify({
      mcpServers: { "chrome-devtools": { command: "node", args: ["cdt.js"] } },
    }, null, 2));
    fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({
      mcpServers: { pencil: { command: "pencil.exe", type: "stdio" } },
      customKey: 42,
    }, null, 2));
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "config.toml"), [
      "[mcp_servers.chrome-devtools]",
      'command = "node"',
      "",
      '[hooks.state."project-journal@dotskills:hooks/hooks.json:stop:0:0"]',
      "allowed = true",
      "",
    ].join("\n"));

    const fakeBin = path.join(home, ".dotskills", "bin", process.platform === "win32" ? "gortex.exe" : "gortex");
    fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
    fs.writeFileSync(fakeBin, "binary");

    installGortex({ root: ROOT, home, env: { ...hostlessEnv() }, skipDownload: true });
    installGortex({ root: ROOT, home, env: { ...hostlessEnv() }, skipDownload: true });

    const agyHooks = JSON.parse(fs.readFileSync(path.join(agyDir, "hooks.json"), "utf8"));
    assert.ok(agyHooks["orca-status"]);
    assert.ok(agyHooks["dotskills-gortex"]);

    const agyMcp = JSON.parse(fs.readFileSync(path.join(agyDir, "mcp_config.json"), "utf8"));
    assert.ok(agyMcp.mcpServers["chrome-devtools"]);
    assert.ok(agyMcp.mcpServers.gortex);

    const claudeJson = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(claudeJson.customKey, 42);
    assert.ok(claudeJson.mcpServers.pencil);
    assert.ok(claudeJson.mcpServers.gortex);

    const codexToml = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.match(codexToml, /\[mcp_servers\.chrome-devtools\]/);
    assert.match(codexToml, /project-journal@dotskills/);
    assert.equal((codexToml.match(/\[mcp_servers\.gortex\]/g) || []).length, 1);

    const updatedToml = upsertCodexTomlMcp(codexToml, "D:/tools/gortex.exe");
    assert.equal((updatedToml.match(/\[mcp_servers\.gortex\]/g) || []).length, 1);
    assert.match(updatedToml, /D:\/tools\/gortex\.exe/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
