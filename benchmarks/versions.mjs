/**
 * versions — 옛 판의 체크아웃과 지금 판에 같은 일을 시켜 견준다. run-bench --baseline <폴더> 가 부른다.
 * 호스트에 설치하지 않는다. 임시 폴더에 플러그인을 복사해 호스트가 부를 명령을 그대로 부른다.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const CORE = ["decision-memory", "maintenance", "project-journal", "verify-harness"]; // 세션 시작 훅이 있는 기본 플러그인
const SKILLS = ["plugins/jev", "plugins/modular-build", "plugins/parallel-orchestration", "plugins/project-journal", "skills/impeccable", "skills/master-prompt"];
const RUNS = 15, DECISIONS = 1000, ITEMS = 500;

export async function benchVersions({ root, baseline, base, env, times }) {
  const sides = [];
  for (const [side, source] of [["before", baseline], ["after", root]]) sides.push({
    version: JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8")).version,
    sessionStart: prepareSessionStart(path.join(base, side), source, env),
    decisionCheck: await decisionCheck(path.join(base, side), source, times),
    skillBytes: SKILLS.reduce((sum, name) => sum + Buffer.byteLength(fs.readFileSync(path.join(source, name, "SKILL.md"), "utf8").replaceAll("\r\n", "\n")), 0),
  });
  const sorted = (list) => list.sort((a, b) => a - b)[Math.floor(RUNS / 2)];
  // 두 판을 번갈아 재서 PC 의 부하가 한쪽에만 얹히지 않게 한다. 첫 회는 버린다.
  const all = sides.map(() => []), help = sides.map(() => []);
  for (let i = 0; i <= RUNS; i++) for (const [at, { sessionStart }] of sides.entries()) {
    const started = performance.now();
    await sessionStart.once();
    const finished = performance.now();
    await node([path.join(at ? root : baseline, "scripts", "cli.mjs"), "--help"], { env });
    if (i) { all[at].push(finished - started); help[at].push(performance.now() - finished); }
  }
  for (const [at, side] of sides.entries()) {
    side.sessionStart = { commands: side.sessionStart.commands, median: sorted(all[at]), runs: RUNS };
    side.help = { median: sorted(help[at]), runs: RUNS };
  }
  return { before: sides[0], after: sides[1] };
}

const node = (argv, { cwd, env, input = "" }) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, argv, { cwd, env, windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
  child.on("error", reject).on("close", (code) => (code ? reject(new Error(`${path.basename(argv[0])} 실패(종료 ${code})`)) : resolve()));
  child.stdin.on("error", () => {}).end(input);
});

/** once 는 호스트처럼 등록된 명령을 동시에 띄우고 모두 끝날 때까지 기다린다. */
function prepareSessionStart(dir, source, env) {
  const skills = path.join(dir, "skills"), dot = path.join(dir, ".dotskills"), cwd = path.join(dir, "project");
  for (const name of CORE) fs.cpSync(path.join(source, "plugins", name), path.join(skills, name), { recursive: true });
  fs.cpSync(path.join(source, "plugins", "decision-memory"), path.join(dot, "decision-memory"), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const single = fs.existsSync(path.join(skills, "project-journal", "hooks", "session-start.json"));
  const commands = single ? [[path.join(source, "scripts", "hook-bridge.mjs"), "claude", "SessionStart", skills]]
    : CORE.flatMap((name) => JSON.parse(fs.readFileSync(path.join(skills, name, "hooks", "hooks.json"), "utf8")).hooks.SessionStart
      .flatMap(({ hooks }) => hooks.map(({ command }) => [/"([^"]+)"/.exec(command)[1].replace("${CLAUDE_PLUGIN_ROOT}", path.join(skills, name))])));
  const input = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: "bench", cwd });
  const one = (argv) => node(argv, { cwd, env: { ...env, DOTSKILLS_HOME: dot }, input });
  return { commands: commands.length, once: () => Promise.all(commands.map(one)) };
}

/** 체크리스트 500줄과 결정 1,000건을 맞춰 본다. 바뀐 것이 없는 두 번째부터의 시간이다. */
async function decisionCheck(dir, source, times) {
  const load = (file) => import(pathToFileURL(path.join(source, "plugins", "decision-memory", "lib", file)).href);
  const { openStore } = await load("store.mjs"), { checkDecisions } = await load("conflicts.mjs");
  const cwd = path.join(dir, "checked"), checklist = path.join(cwd, "CHECKLIST.md"), before = process.env.DOTSKILLS_HOME;
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.writeFileSync(checklist, Array.from({ length: ITEMS }, (_, i) => `- [ ] T${i} Sample task dm #${i * 2 + 1}\n`).join(""));
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(checklist, old, old);
  process.env.DOTSKILLS_HOME = path.join(dir, ".dotskills");
  const store = openStore(path.join(dir, "decisions.db"));
  try {
    for (let i = 0; i < DECISIONS; i++) store.add("decision", { text: `Sample decision ${i}`, project: "bench" });
    return times(RUNS, () => { const started = performance.now(); checkDecisions(store, cwd); return performance.now() - started; });
  } finally {
    store.close();
    if (before === undefined) delete process.env.DOTSKILLS_HOME; else process.env.DOTSKILLS_HOME = before;
  }
}
