// Verify nested maps without changing the legacy root check.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

test("recursive reports all nested drift, legacy check stays root-only", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nested-map-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
  const check = (...args) => spawnSync(process.execPath,
    ["plugins/modular-build/scripts/module-map.mjs", "check", "--root", root, ...args], { encoding: "utf8" });
  fs.mkdirSync(path.join(root, "sub"));
  write("MODULE_MAP.md", "[sub](sub/MODULE_MAP.md)\n### `sub`\n- 파일: `a.js`, `b.py`");
  write("sub/a.js", "'use strict';\n// Read entries");
  write("sub/b.py", '"""Write entries"""');
  write("sub/MODULE_MAP.md", "[bad](../gone/MODULE_MAP.md)\n### `.`\n- 파일: `a.js`, `ghost.js`\n- 의도: `a.js` Old");
  assert.equal(check().status, 0);
  const bad = check("--recursive");
  assert.equal(bad.status, 1);
  for (const term of ["ghost.js", "b.py", "gone/MODULE_MAP.md", "Read entries"]) assert.ok(bad.stdout.includes(term), bad.stdout);
  write("sub/MODULE_MAP.md", "[root](../MODULE_MAP.md)\n### `.`\n- 파일: `a.js`, `b.py`\n- 의도: `a.js` Read entries");
  assert.equal(check("--recursive").status, 0);
  write("MODULE_MAP.md", "[sub](sub/MODULE_MAP.md)");
  assert.equal(check("--recursive").status, 0);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  assert.equal(spawnSync("git", ["add", "."], { cwd: root }).status, 0);
  write("sub/untracked.js", "// Newly added source");
  assert.match(check("--recursive").stdout, /untracked\.js/);
  write("MODULE_MAP.md", "# Orphan");
  assert.match(check("--recursive").stdout, /missing link from root/);
});

test("이 저장소의 재귀 검사는 --strict 로도 통과한다", () => {
  const result = spawnSync(process.execPath, ["plugins/modular-build/scripts/module-map.mjs", "check", "--recursive", "--strict"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("check 가 아닌 명령도 모르는 옵션을 거절하고 지도를 쓰지 않는다", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "map-options-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "a.js"), "// A");
  for (const command of ["init", "stat", "sync"]) for (const args of [["--root"], ["--root", root, "--root", root], [`--root=${root}`], ["--strict"], ["--recursive"]]) {
    const result = spawnSync(process.execPath, [path.resolve("plugins/modular-build/scripts/module-map.mjs"), command, ...args], { cwd: root, encoding: "utf8" });
    assert.deepEqual([result.status, result.stdout], [2, ""], `${command} ${args}: ${result.stderr}`);
    assert.match(result.stderr, new RegExp(`^map ${command}: .*--`));
  }
  assert.deepEqual(fs.readdirSync(root), ["a.js"]);
});

test("without git, files are visited in code-unit order on every filesystem", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "map-order-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // NTFS 는 대소문자를 섞고, ext4 는 해시 순서로 준다. U+10000 은 UTF-16 으로 U+FFE6 보다 앞이다.
  for (const dir of ["a", "B", "_c", "\u{10000}", "\uffe6"]) {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, "x.js"), "// X");
    fs.writeFileSync(path.join(root, dir, "MODULE_MAP.md"), "### `.`\n- 파일: `x.js`");
  }
  fs.writeFileSync(path.join(root, "MODULE_MAP.md"), ["a", "B", "_c", "\u{10000}", "\uffe6"].map(dir => `[${dir}](${dir}/MODULE_MAP.md)`).join("\n"));
  const result = spawnSync(process.execPath,
    ["plugins/modular-build/scripts/module-map.mjs", "check", "--recursive", "--root", root], { encoding: "utf8" });
  const order = [...result.stdout.matchAll(/^지도: (\S*?)[\\/]?MODULE_MAP\.md/gm)].map(found => found[1]);
  assert.deepEqual(order, ["B", "", "_c", "a", "\u{10000}", "\uffe6"], result.stdout + result.stderr);
});

test("shared intent fixtures", async () => {
  const { intent } = await import("../plugins/modular-build/scripts/recursive.mjs");
  const cases = JSON.parse(fs.readFileSync(new URL("./map-intents.json", import.meta.url)));
  for (const [ext, src, want] of cases) assert.equal(intent("a." + ext, src), want, src);
});

test("map links respect titles, references, code and ignored maps", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "map-links-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  fs.mkdirSync(path.join(root, "thirdparty"));
  fs.writeFileSync(path.join(root, ".gitignore"), "thirdparty/\n");
  fs.writeFileSync(path.join(root, "thirdparty/MODULE_MAP.md"), "# Ignored");
  fs.writeFileSync(path.join(root, "MODULE_MAP.md"), [
    '[x](title/MODULE_MAP.md "title")', '[x]: ref/MODULE_MAP.md',
    '`[x](inline/MODULE_MAP.md)`', '~~~', '[x](fence/MODULE_MAP.md)', '~~~',
  ].join("\n"));
  const result = spawnSync(process.execPath,
    ["plugins/modular-build/scripts/module-map.mjs", "check", "--recursive", "--root", root], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /title\/MODULE_MAP/);
  assert.match(result.stdout, /ref\/MODULE_MAP/);
  assert.doesNotMatch(result.stdout, /inline|fence|thirdparty/);
});

// 설치 안내는 엔진을 띄우지 못했을 때만 나온다. 엔진이 돌아 2 를 돌려주면 그 오류를 그대로 넘긴다.
for (const [command, action] of [["map", "index"], ["hub", "init"]]) for (const status of [1, 2]) test(command + " engine guidance, exit " + status, t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "map-engine-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, command), "process.exit(2)");
  const env = { ...process.env, DOTSKILLS_ENGINE: status === 2 ? process.execPath : path.join(cwd, "missing") };
  const result = spawnSync(process.execPath, [path.resolve("scripts/cli.mjs"), command, action], { cwd, env, encoding: "utf8" });
  assert.equal(result.status, status);
  if (status === 1) assert.match(result.stderr, /dotskills install/);
  else assert.equal(result.stderr, "");
});
