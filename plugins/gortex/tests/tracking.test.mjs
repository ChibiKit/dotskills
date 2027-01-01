// node --test plugins/gortex/tests/tracking.test.mjs
// 저장소 등록 판정(v2.0.0 트랙 3 QA 의 C01–C06). 실제 git 으로 만든 작업 트리를 쓰고, 데몬은 띄우지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isGitRepository, isRepoTracked, trackingState } from "../hooks-handlers/gortex-env.mjs";
import { handleSessionStart } from "../hooks-handlers/on-session-start.mjs";
import { parseYaml } from "../hooks-handlers/yaml-lite.mjs";

const HOOK = fileURLToPath(new URL("../hooks-handlers/on-session-start.mjs", import.meta.url));
const slash = (file) => file.split(path.sep).join("/");
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:GIT_|GORTEX|DOTSKILLS_)/.test(key)));

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.DOTSKILLS_TEST_TMP || os.tmpdir(), "gortex-track-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const home = path.join(root, "home"), bin = path.join(root, "gortex.exe"), at = (...parts) => path.join(root, ...parts);
  fs.mkdirSync(path.join(home, ".gortex"), { recursive: true });
  fs.writeFileSync(bin, "");
  const git = (cwd, ...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always", ...args], { cwd, env: CLEAN, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  };
  const repo = (name) => { const dir = at(name); fs.mkdirSync(dir, { recursive: true }); git(dir, "init", "-q"); git(dir, "commit", "-q", "--allow-empty", "-m", "x"); return dir; };
  const config = (text) => fs.writeFileSync(path.join(home, ".gortex", "config.yaml"), text);
  const list = (...dirs) => config(`repos:\n${dirs.map((dir) => `  - path: "${slash(dir)}"\n`).join("")}`);
  const opts = { home, env: {} };
  /** 세션 시작 한 번. 띄우려던 감시기의 인자와 안내 글을 돌려준다. */
  const start = (cwd, env = {}) => {
    const calls = [];
    const run = (_file, args) => { calls.push(args); return Object.assign(new EventEmitter(), { unref() {} }); };
    const reply = JSON.parse(handleSessionStart({ cwd }, { home, gortexBin: bin, env: { DOTSKILLS_HOME: at("dot"), GORTEX_HOME: path.join(home, ".gortex"), ...env }, spawn: run }));
    return { tracks: calls.filter((args) => args.includes("--track")).length, text: reply.hookSpecificOutput?.additionalContext ?? null };
  };
  return { root, home, bin, at, git, repo, config, list, opts, start };
}

test("C01: 본 저장소의 .gortex.yaml 을 연결된 작업 트리도 따른다", (t) => {
  const f = fixture(t), main = f.repo("본 저장소 日本");
  for (const [name, flags] of [["abs", []], ["rel", ["-c", "worktree.useRelativePaths=true"]]]) f.git(main, ...flags, "worktree", "add", "-q", "--detach", f.at(name));
  assert.equal(isRepoTracked(f.at("abs"), f.opts), false);
  fs.writeFileSync(path.join(main, ".gortex.yaml"), "");
  for (const dir of [main, f.at("abs"), f.at("rel")]) assert.equal(isRepoTracked(dir, f.opts), true, dir);
  const { tracks, text } = f.start(f.at("abs"));
  assert.equal(tracks, 0);
  assert.match(text, /연결돼 있습니다/);
});

test("C02: 별도 Git 디렉터리와 서브모듈의 연결 작업 트리도 등록을 따른다", (t) => {
  const f = fixture(t), source = f.repo("source");
  f.git(f.root, "clone", "-q", "--separate-git-dir", f.at("metadata"), source, f.at("separate"));
  f.git(f.at("separate"), "worktree", "add", "-q", "--detach", f.at("separate-linked"));
  const parent = f.repo("parent"), sub = path.join(parent, "sub");
  f.git(parent, "submodule", "--quiet", "add", slash(source), "sub");
  f.git(sub, "worktree", "add", "-q", "--detach", f.at("sub-linked"));
  f.list(f.at("separate"), sub);
  for (const dir of [f.at("separate"), f.at("separate-linked"), sub, f.at("sub-linked")]) assert.equal(isRepoTracked(dir, f.opts), true, dir);
  // 서브모듈을 가져온 원본이나 등록하지 않은 저장소까지 넓히지 않는다.
  f.list(source);
  for (const dir of [f.at("separate-linked"), sub, f.at("sub-linked"), parent]) assert.equal(isRepoTracked(dir, f.opts), false, dir);
});

test("C03: 같은 경로를 적은 YAML 은 표기와 주석이 달라도 같게 읽는다", (t) => {
  const f = fixture(t), repo = f.repo("포함 폴더/it's#1"), p = slash(repo), q = JSON.stringify(p);
  for (const text of [
    `repos:\n  - path: ${q}\n`, `repos:\n  - path: ${q} # project\n`, `repos: # 목록\n- path: ${p}\n`, `repos:\n  - name: x\n    path: ${q}\n`, `repos: [{ path: ${q}, name: x }]\n`,
    `repos: [\n  { name: x, path: ${q} },   # 첫째\n]\n`, `repos: [{"path":${q}}]`, `version: 1\r\nrepos:\r\n  -\r\n    path: '${p.replaceAll("'", "''")}'\r\n    tags: [a, b]\r\nnext:\r\n  a: 1\r\n`,
  ]) {
    f.config(text);
    assert.equal(trackingState(repo, f.opts), "tracked", text);
  }
  f.config(`exclude:\n  - path: ${q}\nrepos: []\n`);
  assert.equal(trackingState(repo, f.opts), "untracked", "repos 밖의 path 는 등록이 아니다");
  // 읽지 못하는 설정은 미등록이 아니다. 이미 등록했을 수 있는 저장소를 또 등록하지 않는다.
  f.config(`repos: *shared\n`);
  assert.equal(trackingState(repo, f.opts), "unknown");
  assert.deepEqual(f.start(repo), { tracks: 0, text: null });
});

test("C03: yaml-lite 는 설정에 쓰는 표기를 읽고, 모르는 것은 던진다", () => {
  assert.deepEqual(parseYaml(`---\na: 1 # x\nb:\n  - c: "x # y"\n    d: {e: [1, 'two'], f: g}\n  - - h\n    - i\nj: |\n  text: here\n\n  more\nk: C:\\dir\\x\nurl: http://h/p#frag\nl:\n"m n": ""\n`), {
    a: "1", b: [{ c: "x # y", d: { e: ["1", "two"], f: "g" } }, ["h", "i"]], j: "text: here\nmore", k: "C:\\dir\\x", url: "http://h/p#frag", l: null, "m n": "",
  });
  assert.equal(parseYaml("# only\n"), null);
  for (const bad of ["a: &x 1", "a: [1", "a: {b: 1", "a: \"x", "a: !!str x", "a: 1\n   b: 2", "a: [1]]"]) assert.throws(() => parseYaml(bad), SyntaxError, bad);
});

test("C04: 등록을 요청했을 때만 그렇게 말하고, 끝났다고 말하지 않는다", (t) => {
  const f = fixture(t), repo = f.repo("inner");
  const asked = f.start(repo);
  assert.equal(asked.tracks, 1);
  assert.match(asked.text, /새 저장소\(inner\).*등록하도록 요청했습니다/);
  assert.deepEqual(f.start(repo, { DOTSKILLS_GORTEX_AUTO_TRACK: "0" }), { tracks: 0, text: null });
  assert.deepEqual(f.start(repo, { DOTSKILLS_GORTEX_NO_SPAWN: "1" }), { tracks: 0, text: null });
});

test("C05: 한글 경로가 입력 청크 사이에서 갈라져도 안쪽 저장소를 고른다", async (t) => {
  const f = fixture(t), outer = f.repo("outer-store"), inner = f.repo("outer-store/한국 저장소");
  f.list(inner);
  const env = { ...CLEAN, HOME: f.home, USERPROFILE: f.home, GORTEX_HOME: path.join(f.home, ".gortex"), DOTSKILLS_HOME: f.at("dot"), DOTSKILLS_GORTEX_BIN: f.bin, DOTSKILLS_GORTEX_NO_SPAWN: "1" };
  const input = Buffer.from(JSON.stringify({ cwd: inner })), cut = input.indexOf(Buffer.from("한"));
  await Promise.all([0, 1, 2].map(async (offset) => {
    const child = spawn(process.execPath, [HOOK], { env, cwd: outer, windowsHide: true });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    child.stdin.write(input.subarray(0, cut + offset));
    await new Promise((resolve) => setTimeout(resolve, 400));
    child.stdin.end(input.subarray(cut + offset));
    await new Promise((resolve) => child.on("close", resolve));
    assert.match(JSON.parse(out).hookSpecificOutput?.additionalContext ?? "", /저장소\(한국 저장소\)가/, `offset ${offset}`);
  }));
});

test("C06: git 이 인정하지 않는 .git 은 새로 등록하지 않는다", (t) => {
  const f = fixture(t), empty = f.at("empty"), stale = f.at("stale");
  fs.mkdirSync(path.join(empty, ".git"), { recursive: true });
  fs.mkdirSync(stale);
  fs.writeFileSync(path.join(stale, ".git"), `gitdir: ${slash(f.at("gone"))}\n`);
  for (const dir of [empty, stale]) {
    assert.equal(isGitRepository(dir), false);
    assert.deepEqual(f.start(dir), { tracks: 0, text: null });
  }
  const broken = f.repo("broken"), head = path.join(broken, ".git", "HEAD"), sha = "a1".repeat(20);
  for (const text of ["", "\n", "garbage\n", "ref:\n", "ref: heads/main\n", sha.slice(1) + "\n"]) {
    fs.writeFileSync(head, text);
    assert.equal(isGitRepository(broken), false, JSON.stringify(text));
    assert.equal(f.start(broken).tracks, 0, JSON.stringify(text));
  }
  for (const text of ["ref: refs/heads/main\n", "ref: refs/heads/main", sha + "\n", "b2".repeat(32) + "\n"]) {
    fs.writeFileSync(head, text);
    assert.equal(isGitRepository(broken), true, JSON.stringify(text));
  }
  const main = f.repo("main");
  f.git(main, "worktree", "add", "-q", "--detach", f.at("linked"));
  f.git(f.root, "clone", "-q", "--separate-git-dir", f.at("meta"), main, f.at("separate"));
  for (const dir of [main, f.at("linked"), f.at("separate")]) {
    assert.equal(isGitRepository(dir), true, dir);
    assert.equal(f.start(dir).tracks, 1, dir);
  }
});
