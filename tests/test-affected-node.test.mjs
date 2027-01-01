// 계산한 이름으로 불러오는 모듈이 있으면 전체로 넓히는지, Node 시험 실행기가 찾는 이름을 모두 시험으로 보는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { JS, PYTHON, full, repository, scoped } from "./support/affected-repo.mjs";

const NODE = 'import test from "node:test";\n';

test("계산한 이름으로 불러오는 모듈이 있으면 JS 변경은 전체를 고른다", (t) => {
  const { plan } = repository(t, { ...JS, ...PYTHON, "src/one.js": "", "src/prompt.md": "hi", "tests/reader.test.js": 'readFileSync("src/prompt.md");\n' });
  const dynamic = (source, file = "src/b.js") => {
    const answer = plan({ [file]: source });
    full(answer, "dynamic_import");
    assert.equal(answer.details[0].file, file);
    assert.match(answer.details[0].why, /computed name/);
    assert.deepEqual(answer.commands, [{ cwd: ".", argv: ["npm", "test"] }, { cwd: ".", argv: ["python", "-m", "pytest"] }]);
  };
  for (const source of [
    'export * from "./a.js";\nawait import(process.env.MODE === "x" ? "./one.js" : "./a.js");\n',
    'await import(process.env.MODULE || "./a.js");\n',
    "await import(`./${process.env.NAME}.js`);\n",
    'await import("./" + name);\n',
    'const target = "./a.js";\nawait import(target);\n',
    'const x = require(process.env.MODULE ?? "./a.js");\n',
    'require.resolve(name);\n',
    "require?.(name);\n",
    "await import(/* why */ name);\n",
  ]) dynamic(source);
  dynamic("await import(process.env.MODULE);\n", "tests/other.test.js");

  // 글자로 적은 이름과, 주석·문자열 속의 글은 그대로 좁힌다.
  scoped(plan({ "src/b.js": 'await import("./a.js");\nawait import(`./a.js`, {});\nrequire("./a.js");\n// import(name)\nconst s = "import(name)";\n' }), ["tests/c.test.js"]);
});

test("다른 파일이 계산한 이름으로 불러올 수 있는 JS 모듈도 전체를 고르고, 다른 언어와 문서는 그대로 둔다", (t) => {
  const { plan } = repository(t, { ...JS, ...PYTHON, "src/load.js": 'await import(process.env.MODULE || "./one.js");\n', "src/one.js": "", "src/data.json": "{}", "tests/load.test.js": 'import "../src/load.js";\n', "tests/plugin.js": "" });
  for (const changes of [{ "src/a.js": "// x\n" }, { "src/data.json": "[]" }, { "tests/other.test.js": "// x\n" }, { "tests/plugin.js": "// x\n" }, { "tests/plugin.js": null }, { "src/new.ts": "" }]) {
    const answer = plan(changes);
    full(answer, "dynamic_import");
    assert.match(answer.details[0].why, /src\/load\.js/);
  }
  scoped(plan({ "lib/pkg/a.py": "A = 2\n" }), ["pytests/test_b.py"]);
  assert.equal(plan({ "docs/guide.md": "y\n" }).mode, "none");
});

// 계산한 이름의 import 가 그래프에 안 보이는 길로 실행되는 세 경우. bad.mjs 를 고치면 전체 실행은 실패하는데 그래프로 좁힌 시험은 통과한다.
const LOAD = "if (!(await import(name)).ok) throw new Error(\"bad\");\n";
const BOOT = `const part = "bad", name = \`./\${part}.mjs\`;\n${LOAD}`;
const HIDDEN = [
  {
    name: "node --import 로 미리 불러오는 파일", script: "node --import=./boot.mjs --test", args: ["--import=./boot.mjs"], loader: "boot.mjs",
    files: { "boot.mjs": BOOT, "tests/b.test.mjs": `${NODE}test("b", () => {});\n` },
  },
  {
    name: "시험이 계산한 이름으로 실행하는 파일", script: "node --test", loader: "boot.mjs",
    files: { "boot.mjs": BOOT, "tests/b.test.mjs": `${NODE}import { execFileSync } from "node:child_process";\ntest("b", () => { execFileSync(process.execPath, [["bo", "ot.mjs"].join("")], { stdio: "pipe" }); });\n` },
  },
  {
    name: "변수에 옮겨 담은 환경변수", script: "set MOD=./bad.mjs&& node --test", env: { MOD: "./bad.mjs" }, loader: "load.mjs",
    files: { "load.mjs": `const name = process.env.MOD;\nif (name) ${LOAD}`, "tests/b.test.mjs": `${NODE}import "../load.mjs";\ntest("b", () => {});\n` },
  },
];
for (const { name, script, args = [], env, loader, files } of HIDDEN) test(`계산한 이름의 import 가 그래프에 안 보이는 길로 실행돼도 전체를 고른다: ${name}`, (t) => {
  const { root, write, plan } = repository(t, {
    "package.json": JSON.stringify({ scripts: { test: script } }), "bad.mjs": "export const ok = true;\n",
    "tests/a.test.mjs": `${NODE}import "../bad.mjs";\ntest("a", () => {});\n`, "tests/c.test.mjs": `${NODE}test("c", () => {});\n`, ...files,
  });
  const clean = { ...process.env, ...env };
  delete clean.NODE_TEST_CONTEXT;
  const passes = () => spawnSync(process.execPath, [...args, "--test"], { cwd: root, env: clean, windowsHide: true }).status === 0;
  const broken = { "bad.mjs": "export const ok = false;\n" };
  assert.equal(passes(), true);
  write(broken);
  assert.equal(passes(), false);
  const answer = plan(broken);
  full(answer, "dynamic_import");
  assert.ok(answer.details[0].why.startsWith(`${loader} loads`), answer.details[0].why);
});

test("Node 시험 실행기가 찾는 이름을 모두 시험으로 본다", (t) => {
  const names = ["d_test.mjs", "test-other.mjs", "lib/e-test.cjs", "lib/f_test.ts", "lib/test-g.mts", "lib/test.js", "h.test.cts", "i.spec.mjs", "test/deep/j.mjs", "tests/k.js"];
  const up = (file) => "../".repeat(file.split("/").length - 1) || "./";
  const { plan } = repository(t, {
    "package.json": JS["package.json"], "src/a.js": "", "src/b.js": 'export * from "./a.js";\n', "src/latest.js": "", "src/contest.js": "", "src/a.test.js": `${NODE}import "./latest.js"; import "./contest.js";\n`,
    ...Object.fromEntries(names.map((file) => [file, `${NODE}import "${up(file)}src/b.js";\n`])),
  });
  const reached = plan({ "src/a.js": "// x\n" });
  scoped(reached, names);
  assert.deepEqual(reached.commands, [{ cwd: ".", argv: ["node", "--test", ...[...names].sort()] }]);
  // 하나라도 시험으로 보지 않으면 전체가 된다.
  scoped(plan(Object.fromEntries(names.map((file) => [file, `${NODE}// x\n`]))), names);
  scoped(plan({ "d_test.mjs": `${NODE}// x\n` }), ["d_test.mjs"]);
  scoped(plan({ "test-other.mjs": `${NODE}// x\n` }), ["test-other.mjs"]);
  assert.equal(plan(Object.fromEntries(names.map((file) => [file, null]))).mode, "none");
  for (const file of ["src/latest.js", "src/contest.js"]) scoped(plan({ [file]: "// x\n" }), ["src/a.test.js"]);
});

test("시험 이름을 닮은 실행기와 도우미는 전체로 넓힌다", (t) => {
  const runner = repository(t, { ...JS, "package.json": '{"scripts":{"test":"node scripts/test-all.mjs"}}', "scripts/test-all.mjs": 'import "./list.mjs";\n', "scripts/list.mjs": "" });
  for (const file of ["scripts/test-all.mjs", "scripts/list.mjs"]) full(runner.plan({ [file]: "// x\n" }), "shared_config_changed");
  // vitest·jest 는 test-*.js 를 찾지 않는다. node:test 를 쓰는 파일만 시험이다.
  const vitest = repository(t, { "package.json": '{"devDependencies":{"vitest":"1"}}', "src/test-kit.js": "", "src/a.js": "", "test-node.mjs": `${NODE}import "./src/a.js";\n` });
  full(vitest.plan({ "src/test-kit.js": "// x\n" }), "unknown_change");
  const node = vitest.plan({ "src/a.js": "// x\n" });
  scoped(node, ["test-node.mjs"]);
  assert.deepEqual(node.commands[0].argv, ["node", "--test", "test-node.mjs"]);
});

test("괄호로 감싼 require 의 계산한 이름도 전체를 고른다", (t) => {
  const { plan } = repository(t, { ...JS, "dep.cjs": "", "tests/dep.test.cjs": `${NODE}require("../dep.cjs");\n` });
  for (const source of ["(require)(process.env.FILE);\n", "((require))(process.env.FILE);\n", "( require /* why */ ) (process.env.FILE);\n", "(require.resolve)(process.env.FILE);\n", "(require)?.(process.env.FILE);\n"]) {
    full(plan({ "dep.cjs": source }), "dynamic_import");
  }
  scoped(plan({ "dep.cjs": '(require)("./src/other.js");\n' }), ["tests/dep.test.cjs"]);
});

test("도우미 폴더 안이라도 Node 시험 실행기가 돌리는 파일은 시험이다", (t) => {
  const { plan } = repository(t, {
    "package.json": JS["package.json"], "dep.cjs": "", "helpers/test-other.cjs": `${NODE}require("../dep.cjs");\n`, "test/fixtures/q.cjs": 'require("../../dep.cjs");\n',
    "test/support/real.cjs": `${NODE}require("../../dep.cjs");\n`, "tests/use.test.cjs": `${NODE}require("../test/support/real.cjs");\n`, "test/helpers/data.cjs": "",
  });
  scoped(plan({ "dep.cjs": "// x\n" }), ["helpers/test-other.cjs", "test/fixtures/q.cjs", "test/support/real.cjs", "tests/use.test.cjs"]);
  // 시험 이름이 아닌 도우미·고정 자료를 고치거나 지우면 여전히 전체다.
  for (const data of ["// x\n", null]) full(plan({ "test/helpers/data.cjs": data }), "shared_config_changed");

  // 시험 스크립트가 부르는 도우미는 시험이 되어도 모든 시험의 준비 파일이다.
  const setup = repository(t, { "package.json": '{"scripts":{"test":"node --import ./test/helpers/setup.mjs --test"}}', "test/helpers/setup.mjs": "", "a.test.mjs": NODE });
  full(setup.plan({ "test/helpers/setup.mjs": "// x\n" }), "shared_config_changed");

  // vitest 는 시험 이름이 아닌 파일을 돌리지 않는다.
  const vitest = repository(t, { "package.json": '{"devDependencies":{"vitest":"1"}}', "dep.cjs": "", "test/fixtures/q.cjs": 'require("../../dep.cjs");\n', "helpers/test-other.cjs": 'require("../dep.cjs");\n', "a.test.cjs": 'require("./dep.cjs");\n' });
  scoped(vitest.plan({ "dep.cjs": "// x\n" }), ["a.test.cjs"]);
});
