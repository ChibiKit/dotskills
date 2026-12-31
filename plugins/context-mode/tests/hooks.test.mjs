// 모델 동기화 훅은 오류를 삼키고 언제나 0 으로 끝난다. 필요한 호출에서만 동기화 모듈을 부르는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../hooks-handlers/on-opencode-model-sync.mjs", import.meta.url));

test("OpenCode 를 띄우거나 그 설정을 고칠 때만 모델을 동기화한다", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cm-sync-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const log = path.join(home, "calls.txt");
  fs.mkdirSync(path.join(home, "hooks"));
  fs.writeFileSync(path.join(home, "hooks", "opencode-models-sync.mjs"), `import fs from "node:fs";\nexport const syncOpenCodeProviderModels = async (options) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(options) + "\\n");\n`);
  const synced = (input) => {
    fs.rmSync(log, { force: true });
    const { status, stderr } = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: { ...process.env, DOTSKILLS_HOME: home }, encoding: "utf8", windowsHide: true });
    assert.equal(status, 0, stderr);
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
  };
  for (const input of [
    { tool_name: "Bash", tool_input: { command: "opencode run hi" } },
    { tool_name: "Write", tool_input: { file_path: "/x/opencode.json" } },
    { tool_name: "apply_patch", tool_input: "*** Begin Patch\n*** Update File: conf/opencode.json\n" },
    { toolCall: { name: "run_command", args: { CommandLine: "opencode" } } },
  ]) assert.equal(synced(input), '{"timeoutMs":3000}\n', JSON.stringify(input));
  for (const input of [{ tool_name: "Bash", tool_input: { command: "ls" } }, { tool_name: "Write", tool_input: { file_path: "opencode.json.md" } }, []]) assert.equal(synced(input), "", JSON.stringify(input));
});
