// 설치기가 놓는 배치 그대로 돌린다: 훅은 <홈>/.claude/skills/project-journal, dm 은 <홈>/.dotskills/decision-memory 에 있고 DM_CLI 는 없다.
// 저장소 안에서만 두 폴더가 나란히 있어, 설치본에서 결정 요약과 자동 백업이 조용히 빠지던 결함(OS20)을 막는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLUGINS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function installed({ dotHome } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pj-flat-"));
  const data = dotHome ? path.join(home, dotHome) : path.join(home, ".dotskills");
  const journal = path.join(home, ".claude", "skills", "project-journal"), memory = path.join(data, "decision-memory");
  fs.cpSync(path.join(PLUGINS, "project-journal"), journal, { recursive: true });
  fs.cpSync(path.join(PLUGINS, "decision-memory"), memory, { recursive: true });
  const cwd = path.join(home, "work");
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true }); fs.writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...(dotHome && { DOTSKILLS_HOME: data }) };
  for (const key of ["DM_CLI", "DM_DB", "DM_NAS_DIR", "DUALTRACK_CODEX", ...(dotHome ? [] : ["DOTSKILLS_HOME"])]) delete env[key];
  const run = (file, args = [], input) => spawnSync(process.execPath, [file, ...args], { cwd, env, input, encoding: "utf8", timeout: 20000 });
  const hook = (name, event) => run(path.join(journal, "hooks-handlers", name), [], JSON.stringify({ cwd, hook_event_name: event })).stdout;
  const added = run(path.join(memory, "scripts", "dm.mjs"), ["add", "decision", "--text", "설치본에서도 보이는 결정"]);
  assert.equal(added.status, 0, added.stderr);
  return { data, hook };
}

for (const dotHome of [undefined, "custom-data"]) {
  test(`설치본의 SessionStart·PostCompact 가 DM_CLI 없이 결정 요약을 낸다(${dotHome ? "DOTSKILLS_HOME 지정" : "기본 위치"})`, () => {
    const { hook } = installed({ dotHome });
    for (const [name, event] of [["on-session-start.mjs", "SessionStart"], ["on-compact.mjs", "PostCompact"]]) {
      const context = JSON.parse(hook(name, event)).hookSpecificOutput?.additionalContext ?? "";
      assert.match(context, /## 결정 기억[\s\S]*설치본에서도 보이는 결정/, event);
    }
  });
}

test("설치본의 SessionStart 가 자동 백업을 시작한다", async () => {
  const { data, hook } = installed();
  hook("on-session-start.mjs", "SessionStart");
  const dir = path.join(data, "backups", "dm"), saved = () => fs.existsSync(dir) && fs.readdirSync(dir).some((name) => name.endsWith(".db"));
  for (let i = 0; i < 100 && !saved(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(saved(), "백업 파일이 없다");
});
