// split.py 는 선택 확장이다 — 파이썬이 없어도 쓰기 훅과 split 시험이 깨지지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** PATH 를 빈 폴더로 바꿔 파이썬이 없는 PC 를 만든다. NODE_TEST_CONTEXT 는 안쪽 시험의 출력 형식을 바꾸므로 뺀다. */
function withoutPython(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-optional-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const empty = path.join(dir, "empty");
  fs.mkdirSync(empty);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["PATH", "PYTHON", "NODE_TEST_CONTEXT"].includes(key.toUpperCase())));
  return { dir, run: (args, input) => spawnSync(process.execPath, args, { cwd: dir, input, encoding: "utf8", env: { ...env, PATH: empty, ...extra } }) };
}
const splitTest = ["--test", "--test-reporter=tap", path.join(PLUGIN, "tests", "split.test.mjs")];

test("파이썬이 없으면 split 시험 4건은 이유를 남기고 건너뛴다", t => {
  const result = withoutPython(t).run(splitTest);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.match(/# SKIP .*선택 확장/g)?.length, 4, result.stdout);
});

test("PYTHON 을 직접 정했는데 못 쓰면 건너뛰지 않고 실패한다", t => {
  const result = withoutPython(t, { PYTHON: "no-such-python" }).run(splitTest);
  assert.notEqual(result.status, 0, result.stdout);
  assert.doesNotMatch(result.stdout, /# SKIP/);
});

test("쓰기 훅은 파이썬 없이도 hard 초과를 알리고 직접 나누는 길을 함께 준다", t => {
  const { dir, run } = withoutPython(t);
  fs.mkdirSync(path.join(dir, ".git"));
  const file = path.join(dir, "big.py");
  fs.writeFileSync(file, "x = 1\n".repeat(900));
  const result = run([path.join(PLUGIN, "hooks-handlers", "on-write.mjs")], JSON.stringify({ cwd: dir, tool_input: { file_path: file } }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /hard 임계\(800\)/);
  assert.match(result.stdout, /파이썬 3\.9\+ 가 있으면.*split\.py.*plan/);
  assert.match(result.stdout, /없으면 modular-build §B 대로 직접 나눠라/);
});

test("문서는 split.py 를 선택 확장으로 안내한다", () => {
  const read = (...parts) => fs.readFileSync(path.join(PLUGIN, ...parts), "utf8");
  assert.match(read("SKILL.md"), /\| \(선택, 파이썬 3\.9\+\)[^|]*\| \[split\]\(references\/split\.md\) \|/);
  assert.match(read("references", "split.md"), /선택 확장이다.*Node 만으로 돌고/);
  // 플러그인의 나머지 스크립트와 훅은 파이썬을 실행하지 않는다.
  for (const file of ["scripts/module-map.mjs", "scripts/recursive.mjs", "hooks-handlers/on-write.mjs", "hooks/hooks.json"]) {
    assert.doesNotMatch(read(file), /(?:spawn|exec)\w*\(\s*["'`]python|"command":\s*"python/, file);
  }
});
