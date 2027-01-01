/** hook-sandbox — 임시 홈에 설치기를 실제로 돌리는 훅 시험들이 함께 쓰는 도구. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./fake-engine.mjs";
import { createTempDir, removeTempDir } from "../../scripts/lib/tmp-cleanup.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text)); };
export const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
export const node = (code) => `node "\${CLAUDE_PLUGIN_ROOT}/hooks-handlers/${code}.mjs"`;

export async function sandbox(run) {
  const base = createTempDir("dotskills-test-hooks-"), home = path.join(base, "home"), work = path.join(base, "work"), dot = path.join(home, ".dotskills");
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  const at = (...parts) => path.join(home, ...parts);
  const files = { settings: at(".claude", "settings.json"), codex: at(".codex", "hooks.json"), toml: at(".codex", "config.toml"), agy: at(".gemini", "config", "hooks.json"), openCode: at(".config", "opencode", "opencode.json") };
  write(files.settings, { hooks: { Stop: [{ hooks: [{ type: "command", command: "node /opt/other/stop.mjs" }] }] } });
  write(files.toml, '[marketplaces.dotskills]\nsource = "x"\n');
  write(files.agy, "{}");
  write(files.openCode, { plugins: ["file:///opt/other"] });
  fs.mkdirSync(at(".grok"), { recursive: true }); // 없으면 이 PC 의 PATH 에 grok 이 있는지에 따라 설치 대상이 달라진다
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), HOME: home, USERPROFILE: home, TEMP: base, TMP: base, TMPDIR: base, DOTSKILLS_CODEX_BIN: path.join(ROOT, "tests", "support", "fake-codex.mjs"), DOTSKILLS_PROTECT_SCAN_ROOTS: work };
  for (const name of ["DOTSKILLS_HOME", "DM_DB", "DM_CLI", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "APPDATA", "XDG_CONFIG_HOME"]) delete env[name];
  const spawn = (args, input) => spawnSync(process.execPath, args, { env, cwd: work, input, encoding: "utf8", windowsHide: true, timeout: 60000 });
  const tryCli = (...args) => spawn([path.join(ROOT, "scripts", "cli.mjs"), ...args]);
  const cli = (...args) => { const r = tryCli(...args); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout + r.stderr; };
  const dm = (...args) => { const r = spawn([path.join(dot, "decision-memory", "scripts", "dm.mjs"), ...args]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  /** 등록된 명령을 호스트처럼 셸로 돌린다. */
  const shell = (command, payload) => {
    const r = spawnSync(command, { shell: true, env, cwd: work, input: JSON.stringify(payload), encoding: "utf8", windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout) : {};
  };
  const useLocal = (...names) => write(path.join(dot, "config.json"), { version: 1, localPlugins: names.map((name) => ({ name: `local/${name}`, source: "folder" })) });
  try { await run({ base, home, work, dot, at, files, env, cli, tryCli, dm, shell, useLocal }); } finally { removeTempDir(base); }
}

/** 개인 오버레이의 본보기: 매 프롬프트에 규칙을 넣고, 영어만 있는 답이면 막는다. */
export function overlay(dot, name = "korean-reply") {
  const dir = path.join(dot, "local-plugins", name);
  write(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: 답변 언어 규칙\n---\n`);
  write(path.join(dir, ".claude-plugin", "plugin.json"), { name, version: "9.9.9" });
  write(path.join(dir, "hooks", "hooks.json"), { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: node("on-prompt"), timeout: 5 }] }], Stop: [{ hooks: [{ type: "command", command: node("on-stop"), timeout: 10 }] }] } });
  write(path.join(dir, "hooks-handlers", "on-prompt.mjs"), 'console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "규칙: 한국어로 답한다" } }));\n');
  write(path.join(dir, "hooks-handlers", "on-stop.mjs"), 'import fs from "node:fs";\nconst { last_assistant_message: text = "" } = JSON.parse(fs.readFileSync(0, "utf8"));\nif (text && !/[가-힣]/.test(text)) console.log(JSON.stringify({ decision: "block", reason: "한국어로 다시 쓰십시오" }));\n');
  return dir;
}

export const commandsOf = (hooks, event) => (hooks[event] ?? []).flatMap((entry) => entry.hooks ?? [entry]).map((hook) => hook.command);
export const only = (hooks, event, mark) => {
  const found = commandsOf(hooks, event).filter((command) => command.includes(mark));
  assert.equal(found.length, 1, `${event} ${mark}: ${found.join("\n")}`);
  return found[0];
};
