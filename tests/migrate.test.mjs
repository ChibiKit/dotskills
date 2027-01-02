// 이관: 읽기 전용 계획, 적용, 두 번째 적용 0건, 역순 되돌리기, 도중 실패. 모두 임시 홈에서 돈다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { applyPlan, buildPlan, describePlan, pendingChanges, rollback, unprotectedLegacy } from "../scripts/migrate.mjs";
import { loadLocalState } from "../scripts/dotskills-config.mjs";
import { protectionOf } from "../scripts/protect-marker.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
const json = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };

/** 폴더 전체의 경로·내용 지문. */
function snapshot(dir) {
  const hash = createHash("sha256");
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const file = path.join(dir, name);
    hash.update(`${name}\0`);
    if (fs.statSync(file).isFile()) hash.update(fs.readFileSync(file));
  }
  return hash.digest("hex");
}

async function sandbox(run) {
  const base = createTempDir("dotskills-test-migrate-"), home = path.join(base, "home"), work = path.join(base, "work"), root = path.join(base, "root");
  const dot = path.join(home, ".dotskills"), at = (...parts) => path.join(work, ...parts);
  const repo = (name) => { fs.mkdirSync(at(name), { recursive: true }); git(at(name), "init", "-q"); git(at(name), "commit", "-q", "--allow-empty", "-m", name); return git(at(name), "rev-parse", "HEAD"); };
  json(path.join(root, "plugins", "korean", "dotskills.plugin.json"), { name: "korean", default: "off" });
  fs.mkdirSync(path.join(home, ".claude", "skills", "korean"), { recursive: true });
  const app = repo("app");
  repo("trader"); repo("trader_v2");
  git(at("trader"), "worktree", "add", "-q", at("trader-tree"));
  for (const dir of ["tmp", "scratch", "games/steamapps", "docker-data", "plain"]) fs.mkdirSync(at(dir), { recursive: true });
  json(at("app", ".dotskills.json"), { note: "keep" });
  json(path.join(dot, "tmp-clean.json"), {
    days: 4, protect: [at("app"), at("games"), at("plain"), at("gone")],
    roots: [{ path: at("tmp"), prefixes: ["cargo-"] }, { path: at("scratch"), all: true }],
  });
  json(path.join(dot, "protect-targets.json"), { gitRootCommits: [{ name: "app", rootCommit: app }], folderSignatures: [{ name: "games", markers: ["steamapps"] }] });
  json(path.join(dot, "state", "local.json"), { protectBoth: ["trader*"], protectTmpclean: ["*docker*", "nowhere"] });
  fs.mkdirSync(path.join(dot, "worklog"));
  fs.writeFileSync(path.join(dot, "worklog", "2026-01-01.md"), "log\n");
  fs.mkdirSync(path.join(dot, "decision-memory"));
  const db = new DatabaseSync(path.join(dot, "decision-memory", "app.db"));
  db.exec("CREATE TABLE decisions(id INTEGER); INSERT INTO decisions VALUES (1), (2)");
  db.close();
  fs.writeFileSync(path.join(dot, "decision-memory", "lost.db-wal"), "");
  const env = { PATH: process.env.PATH, TEMP: path.join(base, "elsewhere") };
  const plan = () => buildPlan({ env, home, root, scanRoots: [work], cwd: root });
  try { await run({ base, dot, home, root, at, env, plan, app }); } finally { removeTempDir(base); }
}

test("계획은 아무것도 쓰지 않고 옮길 것을 모두 적는다", () => sandbox(({ base, at, plan, app }) => {
  const before = snapshot(base), got = plan();
  assert.equal(snapshot(base), before);
  const kinds = Object.fromEntries(got.markers.map((item) => [path.basename(item.path), [item.kind, item.status]]));
  assert.deepEqual(kinds, {
    app: ["tmpclean", "merge"], "docker-data": ["tmpclean", "create"], plain: ["tmpclean", "create"],
    scratch: ["disposable", "create"], trader: ["protect", "create"], trader_v2: ["protect", "create"],
  });
  assert.deepEqual(got.covered, [{ path: at("trader-tree"), by: at("trader") }]);
  assert.deepEqual(got.missing.map((item) => path.basename(item.path)).sort(), ["gone", "nowhere"]);
  const { tmpClean, protectedPaths, enabledPlugins } = got.config.after;
  assert.deepEqual(protectedPaths, [{ signature: ["steamapps"] }]);
  assert.deepEqual(enabledPlugins, { korean: true });
  assert.equal(tmpClean.days, 4);
  assert.equal(tmpClean.extraRoots.length, 2);
  // 상대 위치의 기준은 이 PC 에 사본이 하나뿐인 저장소다.
  assert.deepEqual(tmpClean.extraRoots[0].prefixes, ["cargo-"]);
  assert.match(tmpClean.extraRoots[0].gitRootCommit, /^[0-9a-f]{40}$/);
  assert.equal(tmpClean.extraRoots[0].relative, "../tmp");
  assert.ok(app);
  assert.match(got.notes.join("\n"), /lost\.db-wal/);
}));

test("같은 저장소가 둘이면 정리 루트를 넓히지 않도록 옛 목록에 남긴다", () => sandbox(({ at, plan }) => {
  for (const name of ["trader", "trader_v2"]) fs.rmSync(at(name), { recursive: true, force: true });
  execFileSync("git", ["clone", "-q", at("app"), at("app-copy")], { stdio: "ignore", windowsHide: true });
  const got = plan();
  assert.equal(got.config.after.tmpClean.extraRoots, undefined);
  assert.equal(got.notes.filter((line) => /그대로 둡니다/.test(line)).length, 2);
}));

test("적용하면 옛 보호 폴더가 모두 보호되고, 두 번째 적용은 0건이다", () => sandbox(async ({ dot, at, env, plan }) => {
  const first = plan(), result = await applyPlan(first, { env });
  assert.equal(result.changes, pendingChanges(first));
  assert.deepEqual(unprotectedLegacy(first), []);
  assert.deepEqual(protectionOf(at("trader-tree")), { tmpclean: true, worktreeCleanup: true });
  assert.deepEqual(protectionOf(at("app")), { tmpclean: true, worktreeCleanup: false });
  assert.equal(JSON.parse(fs.readFileSync(at("app", ".dotskills.json"), "utf8")).note, "keep");
  const journal = JSON.parse(fs.readFileSync(result.journal, "utf8"));
  assert.equal(journal.status, "done");
  assert.deepEqual(journal.databases[0].rows, { decisions: 2 });
  assert.equal(journal.files.length, 3);
  const after = snapshot(dot);
  assert.deepEqual(await applyPlan(plan(), { env }), { id: null, changes: 0 });
  assert.equal(snapshot(dot), after);
}));

test("되돌리면 이관 전과 같고, 그 뒤 고친 파일은 남긴다", () => sandbox(async ({ dot, at, env, plan }) => {
  const work = path.dirname(at("app")), before = snapshot(work);
  const { id } = await applyPlan(plan(), { env });
  assert.deepEqual(rollback(id, { dotHome: dot }).kept, []);
  assert.equal(snapshot(work), before);
  assert.equal(fs.existsSync(path.join(dot, "config.json")), false);
  assert.deepEqual(rollback(id, { dotHome: dot }), { restored: [], kept: [] });

  const again = await applyPlan(plan(), { env, now: new Date(Date.now() + 1000) });
  fs.writeFileSync(at("plain", ".dotskills.json"), '{"protect":true}');
  assert.deepEqual(rollback(again.id, { dotHome: dot }).kept, [at("plain", ".dotskills.json")]);
  assert.equal(fs.readFileSync(at("plain", ".dotskills.json"), "utf8"), '{"protect":true}');
  assert.throws(() => rollback("../../x", { dotHome: dot }), /형식/);
}));

test("도중에 실패하면 쓴 것을 되돌린다", () => sandbox(async ({ at, env, plan }) => {
  const work = path.dirname(at("app")), before = snapshot(work);
  let left = 2;
  const write = ({ file, text }) => { if (!left--) throw new Error("디스크 가득 참"); fs.writeFileSync(file, text); };
  await assert.rejects(applyPlan(plan(), { env, write }), /되돌렸습니다\(파일 2개\): 디스크 가득 참/);
  assert.equal(snapshot(work), before);
}));

test("설치하지 않고 적용만 해도 옛 이름 규칙이 state/local.json 에 남고, 되돌려도 지워지지 않는다", () => sandbox(async ({ dot, home, root, env, plan }) => {
  const file = path.join(dot, "state", "local.json"), rules = { protectBoth: ["trader*"], protectTmpclean: ["*docker*", "nowhere"], integrationBranches: ["stable"] };
  json(path.join(root, "overlay", "local-defaults.json"), rules);
  fs.rmSync(file);
  const first = plan();
  assert.equal(fs.existsSync(file), false, "계획은 쓰지 않는다");
  assert.match(describePlan(first).join("\n"), /local\.json: 심을 것 \(protectBoth, protectTmpclean, integrationBranches\)/);
  const { id } = await applyPlan(first, { env });
  const { protectBoth, protectTmpclean, integrationBranches } = loadLocalState({ env, home });
  assert.deepEqual({ protectBoth, protectTmpclean, integrationBranches }, rules);
  assert.equal(pendingChanges(plan()), 0);
  rollback(id, { dotHome: dot });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), rules);

  // 사용자가 정한 값은 두고 없는 항목만 더한다.
  json(file, { protectBoth: ["mine"] });
  await applyPlan(plan(), { env, now: new Date(Date.now() + 1000) });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ...rules, protectBoth: ["mine"] });
}));

test("마커를 만들어도 저장소와 연결 워크트리의 git status 가 깨끗하고, 되돌리면 제외 목록도 돌아온다", () => sandbox(async ({ dot, at, env, plan }) => {
  const status = (dir) => git(dir, "status", "--short", "--untracked-files=all"), exclude = (name) => at(name, ".git", "info", "exclude"), read = (file) => fs.readFileSync(file, "utf8");
  // app 의 .dotskills.json 은 이미 있던 미추적 파일이다. trader 의 목록은 줄바꿈 없이 CRLF 로 끝난다.
  fs.mkdirSync(path.dirname(exclude("trader")), { recursive: true });
  fs.writeFileSync(exclude("trader"), "# 메모\r\nbuild");
  fs.rmSync(path.dirname(exclude("trader_v2")), { recursive: true, force: true });
  const before = Object.fromEntries(["app", "trader"].map((name) => [name, read(exclude(name))])), first = plan();
  assert.equal(read(exclude("trader")), before.trader, "계획은 쓰지 않는다");
  const text = describePlan(first).join("\n");
  for (const name of ["app", "trader", "trader_v2"]) assert.ok(text.toLowerCase().includes(fs.realpathSync.native(at(name)).toLowerCase() + path.join(path.sep, ".git", "info", "exclude")), text);
  const { id } = await applyPlan(first, { env });
  for (const name of ["app", "trader", "trader_v2", "trader-tree"]) assert.equal(status(at(name)), "", name);
  assert.equal(read(exclude("trader")), "# 메모\r\nbuild\r\n.dotskills-protect\r\n");
  assert.equal(read(exclude("trader_v2")), ".dotskills-protect\n");
  // 연결 워크트리 안에 놓은 마커도 같은 목록이 숨긴다.
  fs.writeFileSync(at("trader-tree", ".dotskills-protect"), "");
  assert.equal(status(at("trader-tree")), "");
  // 마커만 지워 다시 적용해도 줄이 늘지 않는다.
  fs.rmSync(at("trader", ".dotskills-protect"));
  const again = plan();
  assert.deepEqual([again.excludes, pendingChanges(again)], [[], 1]);
  await applyPlan(again, { env, now: new Date(Date.now() + 1000) });
  assert.equal(read(exclude("trader")).match(/dotskills-protect/g).length, 1);
  fs.rmSync(at("trader", ".dotskills-protect"));
  rollback(id, { dotHome: dot });
  for (const name of ["app", "trader"]) assert.equal(read(exclude(name)), before[name]);
  assert.equal(fs.existsSync(exclude("trader_v2")), false);
}));

test("이미 무시하는 저장소에는 적지 않고, 추적 중이거나 UTF-8 이 아니면 고치지 않고 알린다", () => sandbox(async ({ at, plan }) => {
  fs.writeFileSync(at("trader", ".gitignore"), ".dotskills-protect\n");
  git(at("app"), "add", ".dotskills.json");
  git(at("app"), "commit", "-q", "-m", "declare");
  const bytes = Buffer.from([0x23, 0xb0, 0xa1, 0x0a]);
  fs.mkdirSync(at("trader_v2", ".git", "info"), { recursive: true });
  fs.writeFileSync(at("trader_v2", ".git", "info", "exclude"), bytes);
  const got = plan();
  assert.deepEqual(got.excludes, []);
  const notes = got.notes.filter((line) => /git status 에 보일 수/.test(line));
  assert.deepEqual([notes.length, notes.some((line) => /추적 중/.test(line)), notes.some((line) => /UTF-8/.test(line))], [2, true, true]);
  assert.deepEqual(fs.readFileSync(at("trader_v2", ".git", "info", "exclude")), bytes);
}));

/** 이 계정이 폴더에 쓰지 못하게 잠근다. 풀어 주는 함수를 돌려준다. */
function lock(dir, { hidden }) {
  if (process.platform !== "win32") { fs.chmodSync(dir, 0o555); return () => fs.chmodSync(dir, 0o755); }
  const icacls = (...args) => execFileSync("icacls", [dir, ...args], { stdio: "ignore", windowsHide: true });
  icacls("/deny", `${os.userInfo().username}:${hidden ? "(F)" : "(WD)"}`);
  return () => icacls("/reset");
}

for (const hidden of [false, true]) test(`마커를 쓸 권한이 없는 폴더는 ${hidden ? "목록을 볼 수 없어도 " : ""}따로 적고 건너뛰며, 옛 목록이 계속 보호한다`, { skip: process.getuid?.() === 0 && "root 는 권한 제한을 받지 않는다" }, () => sandbox(async ({ base, dot, at, env, plan }) => {
  const legacy = fs.readFileSync(path.join(dot, "tmp-clean.json"), "utf8");
  const locks = ["plain", "docker-data", "trader"].map((name) => lock(at(name), { hidden: hidden && name !== "trader" }));
  try {
    const first = plan(), denied = first.markers.filter((item) => item.status === "denied").map((item) => path.basename(item.path)).sort();
    assert.deepEqual(denied, ["docker-data", "plain", "trader"]);
    assert.match(describePlan(first).join("\n"), /마커를 쓸 권한이 없어 건너뛰는 폴더 — 3곳[^\n]*tmp-clean\.json/);
    assert.equal(first.excludes.some((item) => item.file.startsWith(at("trader") + path.sep)), false, "쓰지 않을 마커를 제외 목록에 적지 않는다");
    const { id, changes } = await applyPlan(first, { env });
    assert.ok(id);
    assert.equal(changes, pendingChanges(first));
    // 나머지는 모두 적용되고, 건너뛴 폴더를 지키는 옛 목록은 그대로다.
    assert.ok(protectionOf(at("app")).tmpclean);
    assert.ok(fs.existsSync(at("trader_v2", ".dotskills-protect")));
    assert.equal(fs.readFileSync(path.join(dot, "tmp-clean.json"), "utf8"), legacy);
    assert.deepEqual(unprotectedLegacy(plan()), []);
    assert.equal(pendingChanges(plan()), 0, "건너뛴 폴더 때문에 바꿀 것이 남지 않는다");
    assert.equal((await applyPlan(plan(), { env, now: new Date(Date.now() + 1000) })).id, null);
  } finally { for (const unlock of locks) unlock(); }
  for (const name of ["plain", "docker-data", "trader"]) assert.deepEqual(fs.readdirSync(at(name)).filter((file) => file.startsWith(".dotskills")), [], name);
  assert.equal(pendingChanges(plan()) >= 3, true, "권한이 풀리면 다음 이관에서 마커를 놓는다");
}));

test("마커도 옛 목록도 지키지 않는 폴더가 있으면 권한 없는 폴더와 상관없이 멈춘다", () => sandbox(({ at, plan }) => {
  const got = plan();
  got.markers = [{ path: at("app"), kind: "tmpclean", status: "denied" }];
  assert.deepEqual(unprotectedLegacy(got), [at("plain")]);
}));
