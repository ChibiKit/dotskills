// node --test tests/engine-reuse.test.mjs
// 소스가 그대로면 엔진을 다시 만들지 않고, 릴리스 실행 파일은 검증된 것만 쓰며, uninstall 은 빌드 캐시를 남기지 않는다.
// 가짜 cargo 와 가짜 내려받기만 쓴다. 네트워크와 실제 홈은 건드리지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { installEngine } from "../scripts/lib/engine.mjs";
import { engineAssetName, engineSourceHash } from "../scripts/lib/engine-prebuilt.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXE = process.platform === "win32" ? "dotskills.exe" : "dotskills";
const sha = (data) => createHash("sha256").update(data).digest("hex");

/** 작은 가짜 저장소와 홈. install() 은 { ok, out, builds } 를 준다. builds 는 그 설치가 cargo build 를 부른 횟수다. */
function sandbox(t) {
  const base = createTempDir("dotskills-test-reuse-"), root = path.join(base, "root"), user = path.join(base, "user"), home = path.join(user, ".dotskills"), log = path.join(base, "cargo.log");
  for (const dir of [path.join(root, "engine", "src"), user]) fs.mkdirSync(dir, { recursive: true });
  const write = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
  write("package.json", '{"version":"1.0.0"}');
  write("rules.json", "{}");
  write("engine/Cargo.toml", "[package]\n");
  write("engine/Cargo.lock", "version = 4\n");
  write("engine/src/main.rs", 'const RULES: &str = include_str!("../../rules.json");\nfn main() {}\n');
  // 훅 엔진 자리(~/.dotskills-tier)는 이 프로세스의 홈에서 찾는다.
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = user;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    removeTempDir(base);
  });
  const builds = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").length : 0);
  const install = ({ tag = "x", env = {}, ...options } = {}) => {
    const out = [], real = {}, before = builds();
    for (const name of ["log", "warn", "error"]) { real[name] = console[name]; console[name] = (...args) => out.push(args.join(" ")); }
    try {
      const ok = installEngine({
        root, home, dry: false, reuse: true, verifyVersion: () => {}, verifyPrebuilt: () => {},
        env: { ...hostlessEnv(), ...fakeEngineEnv(), FAKE_CARGO_LOG: log, FAKE_CARGO_TAG: tag, ...env }, ...options,
      });
      return { ok, out: out.join("\n"), builds: builds() - before };
    } finally { Object.assign(console, real); }
  };
  /** 릴리스를 고정한다. 내려받기 대역은 부른 주소를 적고 body 를 놓는다. */
  const release = (body, pin = {}) => {
    write("engine/prebuilt.json", JSON.stringify({ version: "v1.0.0", baseUrl: "https://example.invalid/r", sourceHash: engineSourceHash(root), assets: { [engineAssetName()]: sha("RELEASE") }, ...pin }));
    const urls = [];
    return { urls, download: (url, file) => { urls.push(url); if (body instanceof Error) throw body; fs.writeFileSync(file, body); } };
  };
  const bin = path.join(home, "bin", EXE);
  return { root, user, home, write, install, release, bin, engine: () => fs.readFileSync(bin, "utf8") };
}

test("바뀐 것이 없으면 다시 빌드하지 않고, 소스가 바뀌거나 --force 면 다시 빌드한다", (t) => {
  const { install, write, engine, home } = sandbox(t);
  assert.equal(install({ tag: "a" }).builds, 1);
  const again = install({ tag: "b" });
  assert.deepEqual([again.ok, again.builds, engine()], [true, 0, "FAKE-ENGINE-a"], again.out);
  assert.match(again.out, /다시 빌드하지 않습니다/);
  assert.ok(!fs.existsSync(path.join(home, "bin", EXE.replace("dotskills", "dotskills.prev"))), "직전 판을 지금 판으로 덮지 않는다");

  const forced = install({ tag: "c", force: true });
  assert.deepEqual([forced.builds, engine()], [1, "FAKE-ENGINE-c"]);

  let tag = 0;
  for (const [file, text] of [["engine/src/main.rs", 'const RULES: &str = include_str!("../../rules.json");\nfn main() { }\n'], ["engine/Cargo.toml", "[package]\nname='x'\n"], ["engine/Cargo.lock", "version = 5\n"], ["rules.json", '{"new":1}']]) {
    write(file, text);
    assert.deepEqual([install({ tag: `s${++tag}` }).builds, engine()], [1, `FAKE-ENGINE-s${tag}`], `${file} 가 바뀌었다`);
    assert.equal(install().builds, 0, `${file} 뒤에는 그대로다`);
  }
});

test("놓인 엔진이 없거나 바뀌었거나 돌지 않거나, 기록이 깨졌으면 다시 빌드한다", (t) => {
  const { install, bin, home, engine } = sandbox(t), stamp = path.join(home, "state", "engine-build.json");
  install({ tag: "a" });
  const cases = {
    "엔진이 없다": () => fs.rmSync(bin),
    "엔진이 바뀌었다": () => fs.writeFileSync(bin, "FAKE-ENGINE-tampered"),
    "기록이 없다": () => fs.rmSync(stamp),
    "기록이 깨졌다": () => fs.writeFileSync(stamp, "{"),
    "다른 체크아웃이 놓았다": () => fs.writeFileSync(path.join(home, "state", "repo-path"), "/elsewhere\n"),
  };
  for (const [why, damage] of Object.entries(cases)) {
    damage();
    const { ok, builds } = install({ tag: "fresh" });
    assert.deepEqual([ok, builds, engine()], [true, 1, "FAKE-ENGINE-fresh"], why);
    assert.equal(install().builds, 0, why);
  }
  let calls = 0;
  assert.equal(install({ verifyVersion: () => { if (!calls++) throw new Error("다른 판"); } }).builds, 1, "실행해 본 판이 다르다");
});

test("빌드에 실패하면 기록을 남기지 않아 다음 설치가 다시 빌드한다", (t) => {
  const { install, write, engine } = sandbox(t);
  install({ tag: "a" });
  write("engine/Cargo.lock", "version = 6\n");
  const failed = install({ env: { FAKE_CARGO_MODE: "fail" } });
  assert.deepEqual([failed.ok, engine()], [false, "FAKE-ENGINE-a"]);
  assert.deepEqual([install({ tag: "b" }).builds, engine()], [1, "FAKE-ENGINE-b"]);
});

test("DOTSKILLS_CARGO 로 cargo 를 고르면 소스가 그대로여도 그것으로 빌드한다", (t) => {
  const { install } = sandbox(t);
  install();
  assert.equal(install({ reuse: undefined }).builds, 1);
});

test("빌드를 건너뛰어도 낡은 훅 엔진은 맞추고, 이미 같으면 그 직전 판을 지킨다", (t) => {
  const { install, user } = sandbox(t), tier = path.join(user, ".dotskills-tier", "bin", EXE), prev = path.join(path.dirname(tier), EXE.replace("dotskills", "dotskills.prev"));
  install({ tag: "a" });
  fs.mkdirSync(path.dirname(tier), { recursive: true });
  fs.writeFileSync(tier, "OLD-TIER");
  for (const _ of [1, 2]) {
    assert.equal(install().builds, 0);
    assert.deepEqual([fs.readFileSync(tier, "utf8"), fs.readFileSync(prev, "utf8")], ["FAKE-ENGINE-a", "OLD-TIER"]);
  }
});

test("릴리스: 고정한 SHA-256 과 같은 것만 받아 놓고, 다음 설치는 내려받지도 않는다", (t) => {
  const { install, release, engine } = sandbox(t), { urls, download } = release("RELEASE");
  const first = install({ download });
  assert.deepEqual([first.ok, first.builds, engine()], [true, 0, "RELEASE"], first.out);
  assert.deepEqual(urls, [`https://example.invalid/r/${engineAssetName()}`]);
  install({ download });
  assert.equal(urls.length, 1);
});

test("바이트가 같아도 실행 권한이 빠진 엔진과 훅 엔진은 고쳐 놓는다", { skip: process.platform === "win32" && "윈도우에는 실행 권한이 없다" }, (t) => {
  const { install, user, bin } = sandbox(t), tier = path.join(user, ".dotskills-tier", "bin", EXE), prev = path.join(path.dirname(tier), "dotskills.prev");
  install({ tag: "a" });
  fs.mkdirSync(path.dirname(tier), { recursive: true });
  fs.copyFileSync(bin, tier);
  for (const lost of [bin, tier]) {
    for (const file of [bin, tier]) fs.chmodSync(file, file === lost ? 0o644 : 0o755);
    // 기본 검사(verifyVersion)를 그대로 쓴다.
    const again = install({ verifyVersion: undefined });
    assert.deepEqual([again.ok, again.builds], [true, 0], again.out);
    for (const file of [bin, tier]) assert.doesNotThrow(() => fs.accessSync(file, fs.constants.X_OK), `${lost} 의 권한이 빠진 뒤: ${file}`);
  }
  assert.ok(!fs.existsSync(prev), "같은 바이트로 직전 판을 덮지 않는다");
});

test("릴리스: 믿을 수 없거나 받지 못하면 까닭을 알리고 직접 빌드한다", (t) => {
  const box = sandbox(t), { install, engine } = box;
  const cases = [
    ["다른 바이트", "TAMPERED", {}, {}, /SHA-256 이 다릅니다/],
    ["빈 파일", "", {}, {}, /SHA-256 이 다릅니다/],
    ["404", new Error("curl: (22) 404"), {}, {}, /받지 못했습니다\(curl: \(22\) 404\)/],
    ["평문 http", "RELEASE", { baseUrl: "http://example.invalid/r" }, {}, /https 가 아닙니다/],
    ["주소 없음", "RELEASE", { baseUrl: null }, {}, /https 가 아닙니다/],
    ["짧은 해시", "RELEASE", { assets: { [engineAssetName()]: "abc" } }, {}, /형식이 틀렸습니다/],
    ["이 PC 에서 돌지 않는다", "RELEASE", {}, { verifyPrebuilt: () => { throw new Error("GLIBC_2.39 not found"); } }, /돌지 않습니다\(GLIBC/],
  ];
  for (const [name, body, pin, options, why] of cases) {
    // 앞 경우가 놓은 엔진을 다시 쓰지 않게 치운다. --force 는 릴리스를 아예 보지 않으므로 여기서 쓰지 않는다.
    fs.rmSync(box.home, { recursive: true, force: true });
    const { urls, download } = box.release(body, pin), result = install({ tag: "built", download, ...options });
    assert.deepEqual([result.ok, result.builds, engine()], [true, 1, "FAKE-ENGINE-built"], `${name}: ${result.out}`);
    assert.match(result.out, why, name);
    assert.equal(urls.length, /https|형식/.test(why.source) ? 0 : 1, `${name}: 내려받기 횟수`);
  }
  box.write("engine/prebuilt.json", "{");
  fs.rmSync(box.home, { recursive: true });
  assert.match(install().out, /prebuilt\.json 을 읽지 못했습니다/);
});

test("릴리스: --force 는 쓸 수 있는 릴리스가 있어도 내려받지 않고 cargo 로 한 번 빌드한다", (t) => {
  const { install, release, engine } = sandbox(t), { urls, download } = release("RELEASE");
  for (const tag of ["first", "again"]) {
    const forced = install({ tag, force: true, download });
    assert.deepEqual([forced.ok, forced.builds, urls.length, engine()], [true, 1, 0, `FAKE-ENGINE-${tag}`], forced.out);
  }
  const none = install({ force: true, download, env: { DOTSKILLS_CARGO: "none.js" } });
  assert.deepEqual([none.ok, none.builds, urls.length, engine()], [true, 0, 0, "FAKE-ENGINE-again"], "cargo 가 없으면 전에 놓은 엔진을 둔다");
  assert.match(none.out, /엔진 없이 설치합니다: --force/);
});

test("엔진의 Rust 시험 파일이 생기거나 바뀌어도 다시 빌드하고, 시험 자료는 세지 않는다", (t) => {
  const { root, install, write } = sandbox(t);
  install();
  fs.mkdirSync(path.join(root, "engine", "tests", "store"), { recursive: true });
  for (const text of ["// 새 파일\n", "// 바뀐 파일\n"]) {
    write("engine/tests/store/foo.rs", text);
    assert.deepEqual([install().builds, install().builds], [1, 0], text);
  }
  write("engine/tests/store/data.json", "{}");
  assert.equal(install().builds, 0);
});

test("릴리스: 이 플랫폼 것이 없거나 소스가 다르면 조용히 직접 빌드하고, cargo 도 없으면 엔진 없이 마친다", (t) => {
  const box = sandbox(t), { install } = box;
  for (const pin of [{ assets: {} }, { sourceHash: "0".repeat(64) }]) {
    fs.rmSync(box.home, { recursive: true, force: true });
    const { urls, download } = box.release("RELEASE", pin), result = install({ download });
    assert.deepEqual([result.builds, urls.length], [1, 0]);
    assert.doesNotMatch(result.out, /릴리스 엔진을 쓰지 않습니다/);
  }
  fs.rmSync(box.home, { recursive: true });
  const { download } = box.release("TAMPERED"), none = install({ download, env: { DOTSKILLS_CARGO: path.join(box.root, "none.js") } });
  assert.equal(none.ok, true);
  assert.match(none.out, /엔진 없이 설치합니다: SHA-256 이 다릅니다/);
  assert.ok(!fs.existsSync(box.bin), "검증하지 못한 것은 놓지 않는다");
});

test("소스 해시는 engine/ 밖에서 include_str! 로 끌어오는 실제 파일도 센다", () => {
  const scan = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? scan(path.join(dir, item.name)) : item.name.endsWith(".rs") ? [path.join(dir, item.name)] : []));
  const src = path.join(ROOT, "engine", "src");
  const outside = scan(src).flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/include_(?:str|bytes)!\(\s*"(\.\.[^"]+)"/g)].map(([, rel]) => path.resolve(path.dirname(file), rel))).filter((file) => path.relative(path.join(ROOT, "engine"), file).startsWith(".."));
  assert.ok(outside.length >= 2, "이 시험이 보는 파일이 없다");
  const read = fs.readFileSync, seen = new Set();
  fs.readFileSync = (file, ...rest) => { seen.add(path.resolve(String(file))); return read(file, ...rest); };
  try { engineSourceHash(ROOT); } finally { fs.readFileSync = read; }
  assert.deepEqual(outside.filter((file) => !seen.has(file)), []);
});

/** 데이터 폴더 shared 를 함께 쓰는 여러 홈에서 실제 명령을 돌린다. */
function uninstallBox(t) {
  const base = createTempDir("dotskills-test-uncache-");
  t.after(() => removeTempDir(base));
  const shared = path.join(base, "data"), cache = path.join(shared, "build", "engine");
  const cli = (name, ...args) => {
    const home = path.join(base, name);
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    const env = { ...hostlessEnv(), ...fakeEngineEnv(), HOME: home, USERPROFILE: home, DOTSKILLS_HOME: shared, DOTSKILLS_CODEX_BIN: path.join(home, "none") };
    const result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "cli.mjs"), ...args], { cwd: base, env, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  return { base, shared, cache, cli };
}

test("uninstall 은 빌드 캐시를 지우고, 사용자의 build 폴더와 다른 홈이 쓰는 캐시는 남긴다", (t) => {
  const { shared, cache, cli } = uninstallBox(t), mine = path.join(shared, "build", "mine.txt");
  cli("a", "install", "--host", "claude");
  cli("b", "install", "--host", "claude");
  assert.ok(fs.existsSync(cache), "준비: 설치가 빌드 캐시를 만든다");
  cli("b", "uninstall");
  assert.ok(fs.existsSync(cache), "다른 홈이 아직 쓴다");
  assert.match(cli("a", "uninstall", "--dry-run"), /\[예정\] 엔진 빌드 캐시를 지움/);
  assert.ok(fs.existsSync(cache));
  fs.writeFileSync(mine, "mine");
  cli("a", "uninstall");
  assert.deepEqual([fs.existsSync(cache), fs.readFileSync(mine, "utf8")], [false, "mine"]);

  fs.rmSync(mine);
  cli("a", "install", "--host", "claude");
  assert.ok(fs.existsSync(cache));
  cli("a", "uninstall");
  assert.ok(!fs.existsSync(path.join(shared, "build")), "빈 build 폴더도 남기지 않는다");
});

// 윈도우에서는 정션, 다른 곳에서는 심볼릭 링크다. 정션은 관리자 권한 없이 만들 수 있다.
const LINKED = {
  "build 가 링크다": { at: ["build"], kept: true },
  "build/engine 이 링크다": { at: ["build", "engine"], kept: true },
  "캐시 안에 링크가 있다": { at: ["build", "engine", "release", "deps"], kept: false },
};
for (const [name, { at, kept }] of Object.entries(LINKED)) for (const flags of [[], ["--purge-data"]]) {
  test(`uninstall ${flags.join("")}: ${name} — 링크가 가리키는 폴더의 파일은 모두 남는다`, (t) => {
    const { base, shared, cache, cli } = uninstallBox(t), outside = path.join(base, "outside"), link = path.join(shared, ...at);
    const files = { "keep.txt": "1", "engine/keep.txt": "2", "engine/release/deps/keep.txt": "3", "release/keep.txt": "4" };
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(outside, rel)), { recursive: true }); fs.writeFileSync(path.join(outside, rel), text); }
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(outside, link, "junction");
    const survived = (when) => assert.deepEqual(Object.fromEntries(Object.keys(files).map((rel) => [rel, fs.existsSync(path.join(outside, rel)) && fs.readFileSync(path.join(outside, rel), "utf8")])), files, when);
    cli("a", "install", "--host", "claude");
    survived("설치");
    const preview = cli("a", "uninstall", "--dry-run", ...flags);
    survived("미리 보기");
    const out = cli("a", "uninstall", ...flags);
    survived("제거");
    for (const text of [preview, out]) (kept ? assert.match : assert.doesNotMatch)(text, /링크라 지우지 않습니다/);
    assert.equal(fs.existsSync(flags.length ? shared : kept ? link : cache), kept && !flags.length, "우리 것만 지운다");
  });
}
