// 큰 스킬(impeccable)은 원본 하나를 두고 호스트마다 링크(Windows 는 정션)로 함께 쓴다. 링크를 지워도 원본이 남고, 링크할 수 없으면 복사하는지 임시 홈에서 본다.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { collectOwned, ownedChecker, readManifest, removeOwned, snapshotForeign, writeManifest } from "../scripts/lib/ownership.mjs";
import { isLink, linksTo, sharedSkillDir } from "../scripts/lib/shared-skill.mjs";
import { installStandaloneSkill } from "../scripts/lib/standalone-skill-install.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

const NAME = "impeccable", SRC = path.join(ROOT, "skills", NAME), HOSTS = ["antigravity", "claude", "codex", "grok", "opencode"];
const list = (dir) => fs.readdirSync(dir, { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort();
const source = list(SRC);
const sameAsSource = (dir) => { assert.deepEqual(list(dir), source, dir); for (const name of source) assert.ok(fs.readFileSync(path.join(dir, name)).equals(fs.readFileSync(path.join(SRC, name))), `${dir} ${name}`); };
const temp = (run) => { const base = createTempDir("dotskills-test-shared-"); try { return run(base); } finally { removeTempDir(base); } };
const place = (home, options = {}) => { const result = installStandaloneSkill({ skillName: NAME, root: ROOT, home, env: {}, shared: true, ...options }); assert.equal(result.ok, true, result.notes.join("\n")); return result; };
const storeOf = (home) => sharedSkillDir(NAME, { home, env: {} });

test("다섯 호스트가 원본 하나를 링크로 읽고, 다시 설치해도 그대로다", () => temp((home) => {
  const { targets } = place(home), store = storeOf(home);
  assert.deepEqual(targets.map(({ host }) => host).sort(), HOSTS);
  sameAsSource(store);
  for (const { dest } of targets) {
    assert.ok(linksTo(dest, store), dest);
    assert.match(fs.readFileSync(path.join(dest, "SKILL.md"), "utf8"), /^---\r?\nname: impeccable/);
    assert.ok(fs.readdirSync(path.join(dest, "reference")).includes("guide.md"), "참고 폴더를 훑을 수 있다");
    sameAsSource(dest);
  }
  const again = place(home);
  assert.ok(again.targets.every(({ linked }) => linked) && again.notes.every((line) => /원본과 같음/.test(line)), again.notes.join("\n"));
  fs.rmSync(store, { recursive: true });
  place(home);
  for (const { dest } of targets) sameAsSource(dest);
}));

test("호스트 폴더에서 링크를 지워도 원본과 다른 호스트는 남는다", () => temp((home) => {
  const { targets } = place(home), store = storeOf(home), windows = process.platform === "win32";
  const erase = [
    (dir) => fs.unlinkSync(dir),
    (dir) => fs.rmSync(dir, { recursive: true, force: true }),
    (dir) => { const r = windows ? spawnSync("cmd.exe", ["/d", "/c", "rmdir", "/s", "/q", dir], { encoding: "utf8", windowsHide: true }) : spawnSync("rm", ["-rf", dir], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); },
  ];
  erase.forEach((run, i) => { run(targets[i].dest); assert.equal(isLink(targets[i].dest), false); sameAsSource(store); });
  for (const { dest } of targets.slice(erase.length)) sameAsSource(dest);
}));

test("링크를 만들 수 없거나 열리지 않으면 복사하고, 있던 폴더를 잃지 않는다", () => temp((base) => {
  const denied = () => { throw Object.assign(new Error("operation not permitted"), { code: "EPERM" }); };
  const elsewhere = (_, link) => fs.symlinkSync(path.join(base, "nowhere"), link, "junction");
  for (const [name, makeLink] of Object.entries({ denied, elsewhere })) {
    const home = path.join(base, name), { targets, notes } = place(home, { makeLink });
    assert.equal(notes.filter((line) => line.includes("링크 대신 복사")).length, HOSTS.length);
    for (const { dest } of targets) { assert.equal(isLink(dest), false); sameAsSource(dest); assert.deepEqual(fs.readdirSync(path.dirname(dest)), [NAME]); }
    // 우리 사본을 링크로 바꾸다 실패해도 사본이 제자리에 있다.
    place(home, { makeLink, isOwned: () => true });
    for (const { dest } of targets) { sameAsSource(dest); assert.deepEqual(fs.readdirSync(path.dirname(dest)), [NAME]); }
  }
  // 원본 자리를 쓸 수 없어도 복사한다.
  const home = path.join(base, "blocked");
  write(path.join(home, ".dotskills", "shared-skills"), "파일");
  for (const { dest } of place(home).targets) sameAsSource(dest);
}));

test("사용자 파일이 든 폴더는 복사로 두고, 사용자가 만든 링크는 건드리지 않는다", () => temp((base) => {
  const home = path.join(base, "home"), note = path.join(home, ".claude", "skills", NAME, "my-note.md"), mine = path.join(base, "mine"), link = path.join(home, ".codex", "skills", NAME);
  write(note, "내 글");
  write(path.join(mine, "SKILL.md"), "내 스킬");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(mine, link, "junction");
  const { targets } = place(home);
  assert.equal(fs.readFileSync(note, "utf8"), "내 글");
  assert.equal(isLink(path.dirname(note)), false);
  assert.ok(linksTo(link, mine));
  assert.deepEqual([fs.readdirSync(mine), fs.readFileSync(path.join(mine, "SKILL.md"), "utf8")], [["SKILL.md"], "내 스킬"]);
  assert.equal(targets.filter(({ linked }) => linked).length, HOSTS.length - 2);
}));

test("전에 복사해 둔 폴더는 링크로 바뀌고, 제거하면 저장소의 원본만 남는다", () => temp((home) => {
  const env = {}, sources = [{ name: NAME, dir: SRC }], options = { root: ROOT, home, env, sources };
  const install = (shared) => { const foreign = snapshotForeign(options); const { targets } = place(home, { shared, isOwned: ownedChecker({ home, env }) }); writeManifest(collectOwned({ ...options, foreign }), { home, env }); return targets; };
  assert.ok(install(false).every(({ dest }) => !isLink(dest)));
  assert.equal(readManifest({ home, env }).files.length, source.length * HOSTS.length);
  const targets = install(true), files = readManifest({ home, env }).files;
  assert.ok(targets.every(({ dest }) => linksTo(dest, storeOf(home))));
  assert.equal(files.length, source.length + HOSTS.length, "원본의 파일들과 링크만 적는다");
  assert.equal(files.filter(({ link }) => link).length, HOSTS.length);
  const { problems, kept } = removeOwned({ home, env });
  assert.deepEqual([problems, kept], [[], []]);
  for (const { dest } of targets) assert.equal(fs.existsSync(dest) || isLink(dest), false);
  assert.equal(fs.existsSync(storeOf(home)), false);
  assert.deepEqual(list(SRC), source);
}));

test("명령으로 설치·끄기·제거: 고친 원본은 남기고, 데이터 폴더를 함께 쓰는 다른 홈의 원본은 지우지 않는다", () => sandbox(async ({ base, home, dot, env, work, cli, at }) => {
  const other = path.join(base, "other"), CLI = path.join(ROOT, "scripts", "cli.mjs"), store = path.join(dot, "shared-skills", NAME);
  fs.mkdirSync(path.join(other, ".claude"), { recursive: true });
  const second = (...args) => { const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...env, HOME: other, USERPROFILE: other, DOTSKILLS_HOME: dot }, cwd: work, encoding: "utf8", windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); };
  const mine = at(".claude", "skills", NAME), theirs = path.join(other, ".claude", "skills", NAME);
  cli("install", "--with", NAME);
  second("install", "--with", NAME);
  assert.ok(linksTo(mine, store) && linksTo(theirs, store));
  cli("disable", NAME);
  assert.equal(isLink(mine), false);
  sameAsSource(theirs);
  cli("enable", NAME);
  cli("install");
  sameAsSource(mine);
  second("uninstall");
  assert.equal(isLink(theirs), false);
  sameAsSource(mine);
  fs.appendFileSync(path.join(mine, "SKILL.md"), "\n내 메모\n");
  assert.match(cli("uninstall"), /고친 파일이라 남김/);
  assert.equal(isLink(mine), false);
  assert.deepEqual(list(store), ["SKILL.md"]);
  assert.deepEqual(list(SRC), source);
}));

test("원본 자리도 링크도 쓸 수 없을 때 사용자의 링크 너머에 쓰지 않고, 링크만 떼고 복사한다", () => temp((base) => {
  const home = path.join(base, "home"), mine = path.join(base, "mine"), part = path.join(base, "part"), whole = path.join(home, ".codex", "skills", NAME), claude = path.join(home, ".claude", "skills", NAME);
  write(path.join(mine, "SKILL.md"), "내 스킬");
  write(path.join(part, "guide.md"), "내 참고");
  write(path.join(home, ".dotskills", "shared-skills"), "파일");
  for (const [target, link] of [[mine, whole], [part, path.join(claude, "reference")]]) { fs.mkdirSync(path.dirname(link), { recursive: true }); fs.symlinkSync(target, link, "junction"); }
  const untouched = () => assert.deepEqual([list(mine), list(part), fs.readFileSync(path.join(mine, "SKILL.md"), "utf8"), fs.readFileSync(path.join(part, "guide.md"), "utf8")], [["SKILL.md"], ["guide.md"], "내 스킬", "내 참고"]);
  place(home, { dry: true });
  untouched();
  assert.ok(linksTo(whole, mine), "dry 면 링크도 그대로다");
  const env = {}, options = { root: ROOT, home, env, sources: [{ name: NAME, dir: SRC }] }, foreign = snapshotForeign(options), { notes } = place(home);
  untouched();
  for (const dest of [whole, claude]) { assert.equal(isLink(dest), false); sameAsSource(dest); }
  assert.ok(notes.some((line) => line.includes(whole) && line.includes(mine)), `떼어 낸 링크가 가리키던 곳을 알린다: ${notes.join("\n")}`);
  const owned = collectOwned({ ...options, foreign }).files.filter((item) => item.path.startsWith(whole));
  assert.equal(owned.length, source.length, "새로 놓은 사본은 우리 것으로 적는다");
}));

test("링크를 지우지 못하면 공유 원본을 한 파일도 지우지 않고 알리며, 다음번에 마저 지운다", () => temp((home) => {
  const env = {}, options = { root: ROOT, home, env, sources: [{ name: NAME, dir: SRC }] }, foreign = snapshotForeign(options), { targets } = place(home), store = storeOf(home);
  writeManifest(collectOwned({ ...options, foreign }), { home, env });
  const stuck = targets[0].dest, spies = ["unlinkSync", "rmdirSync"].map((name) => {
    const real = fs[name];
    return mock.method(fs, name, (file, ...rest) => { if (file === stuck) throw Object.assign(new Error("막힘"), { code: "EPERM" }); return real(file, ...rest); });
  });
  let result;
  try { result = removeOwned({ home, env }); } finally { for (const spy of spies) spy.mock.restore(); }
  sameAsSource(store);
  assert.ok(linksTo(stuck, store));
  sameAsSource(stuck);
  assert.ok(result.problems.some((line) => line.includes(stuck) && line.includes("막힘")), result.problems.join("\n"));
  assert.ok(result.removed.every((file) => !file.startsWith(store)), "남긴 원본을 지웠다고 적지 않는다");
  assert.equal(readManifest({ home, env }).files.length, source.length + 1);
  assert.deepEqual(removeOwned({ home, env }).problems, []);
  assert.equal(fs.existsSync(store) || isLink(stuck), false);
}));

test("비켜 둘 이름과 같은 폴더가 이미 있어도 그 폴더를 지우거나 옮기지 않는다", () => temp((base) => {
  const denied = () => { throw Object.assign(new Error("operation not permitted"), { code: "EPERM" }); };
  for (const [name, makeLink] of [["linked", undefined], ["denied", denied]]) for (const copied of [true, false]) {
    const home = path.join(base, `${name}-${copied}`), dest = path.join(home, ".claude", "skills", NAME), other = path.join(`${dest}.old-${process.pid}`, "work.md");
    if (copied) place(home, { shared: false, hosts: ["claude"] });
    write(other, "다른 작업");
    place(home, { makeLink, hosts: ["claude"], isOwned: () => true });
    assert.equal(fs.existsSync(other) && fs.readFileSync(other, "utf8"), "다른 작업", home);
    sameAsSource(dest);
    assert.equal(fs.readdirSync(path.dirname(dest)).length, 2, "비켜 둔 폴더를 남기지 않는다");
  }
}));
