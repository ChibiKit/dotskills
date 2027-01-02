// node --test tests/ci-workflows.test.mjs
// GitHub Actions 워크플로의 문법과 구조. 올리기 전에는 돌려 볼 수 없으므로 어긋나기 쉬운 것을 여기서 잡는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { engineAssetName } from "../scripts/lib/engine-prebuilt.mjs";
import { BASELINE, compare, diagnostics } from "./support/clippy-baseline.mjs";
import { parseYaml } from "./support/yaml-subset.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url)), DIR = path.join(ROOT, ".github", "workflows");
const files = fs.readdirSync(DIR), load = (name) => parseYaml(fs.readFileSync(path.join(DIR, name), "utf8"));
const TOP = ["name", "on", "permissions", "concurrency", "env", "defaults", "jobs"];
const JOB = ["name", "needs", "if", "runs-on", "permissions", "timeout-minutes", "strategy", "env", "defaults", "steps", "outputs"];
const STEP = ["id", "name", "if", "uses", "with", "run", "env", "shell", "working-directory", "timeout-minutes", "continue-on-error"];
const only = (value, allowed, where) => assert.deepEqual(Object.keys(value).filter((key) => !allowed.includes(key)), [], `${where}: 모르는 키`);

/** 워크플로 하나의 구조를 본다. 틀리면 던진다. */
function validate(flow, where) {
  only(flow, TOP, where);
  assert.ok(flow.on && typeof flow.on === "object", `${where}: on`);
  assert.deepEqual(flow.permissions, { contents: "read" }, `${where}: 기본 권한은 읽기뿐이다`);
  assert.ok(Object.keys(flow.jobs ?? {}).length, `${where}: jobs`);
  for (const [id, job] of Object.entries(flow.jobs)) {
    const at = `${where} › ${id}`;
    only(job, JOB, at);
    assert.ok(job["runs-on"], `${at}: runs-on`);
    assert.ok(job["timeout-minutes"] > 0, `${at}: 멈춘 작업을 끝낼 상한`);
    for (const need of [job.needs ?? []].flat()) assert.ok(flow.jobs[need], `${at}: needs ${need}`);
    assert.ok(Array.isArray(job.steps) && job.steps.length, `${at}: steps`);
    // 표현식이 가리키는 matrix 칸이 모든 줄에 있어야 한다.
    const matrix = job.strategy?.matrix ?? {}, rows = matrix.include ?? [matrix];
    for (const [, key] of JSON.stringify(job).matchAll(/matrix\.(\w+)/g)) assert.ok(rows.every((row) => row[key]), `${at}: matrix.${key}`);
    job.steps.forEach((step, index) => {
      const here = `${at} › ${step.name ?? step.uses ?? index}`;
      only(step, STEP, here);
      assert.ok(Boolean(step.uses) !== Boolean(step.run), `${here}: uses 와 run 가운데 하나`);
      // 태그는 나중에 다른 커밋으로 옮길 수 있다.
      if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w./-]+@[0-9a-f]{40}$/, `${here}: 액션은 커밋으로 고정한다`);
      if (!step.run) return;
      assert.doesNotMatch(step.run, /\$\{\{/, `${here}: 표현식은 env 로 넘긴다. 스크립트에 끼우면 값이 명령이 된다`);
      assert.equal(job.defaults?.run?.shell ?? step.shell, "bash", `${here}: 셋 모두 같은 셸`);
      for (const [file] of step.run.matchAll(/(?<![\w/])(?:scripts|plugins|engine|tests)\/[\w./-]+\.(?:mjs|json|toml)/g)) assert.ok(fs.existsSync(path.join(ROOT, file)), `${here}: ${file} 이 없다`);
    });
  }
}
const scripts = (job) => job.steps.map((step) => step.run ?? "").join("\n");

test("모든 워크플로가 문법과 구조에 맞다", () => {
  assert.deepEqual(files.sort(), ["ci.yml", "release.yml"]);
  for (const name of files) validate(load(name), name);
});

test("CI: main 푸시와 PR 마다 세 운영체제에서 Rust·실제 엔진·Node·지도를 모두 검사한다", () => {
  const ci = load("ci.yml"), job = ci.jobs.test, run = scripts(job);
  assert.deepEqual(Object.keys(ci.on).sort(), ["pull_request", "push"]);
  assert.deepEqual(ci.on.push, { branches: ["main"] });
  assert.deepEqual(job.strategy.matrix.os, ["windows-latest", "ubuntu-latest", "macos-latest"]);
  assert.equal(job.strategy["fail-fast"], false, "한 곳이 실패해도 나머지 결과를 본다");
  const order = ["node tests/support/clippy-baseline.mjs", "cargo test --manifest-path engine/Cargo.toml --locked", "DOTSKILLS_HUB_LIVE_ENGINE=", "findChrome", "node scripts/test-all.mjs", "module-map.mjs check --recursive"].map((text) => [text, run.indexOf(text)]);
  for (const [text, at] of order) assert.ok(at >= 0, `없다: ${text}`);
  assert.deepEqual(order.map(([, at]) => at), order.map(([, at]) => at).sort((a, b) => a - b), "엔진을 넘긴 뒤에 Node 시험을 돌린다");
  assert.doesNotMatch(run, /clippy::|-A /, "규칙을 통째로 끄지 않는다");
  assert.ok(!job.steps.some((step) => step["continue-on-error"]), "실패를 넘기지 않는다");
});

test("Clippy: 적어 둔 자리의 경고만 넘기고, 같은 규칙이라도 새로 생긴 것은 모두 잡는다", () => {
  const message = ({ lint, file, code, line = 10, level = "warning" }) => JSON.stringify({ reason: "compiler-message", message: { level, code: lint ? { code: lint } : null, message: "글", rendered: "글", spans: [{ is_primary: true, file_name: file.replaceAll("/", "\\"), line_start: line, column_start: 1, text: [{ text: `    ${code}` }] }] } });
  const check = (...items) => compare(diagnostics(['{"reason":"compiler-artifact"}', ...items.map(message), ""].join("\n")));
  assert.deepEqual(check(...BASELINE, ...BASELINE), { unexpected: [], stale: [] }, "lib 과 lib 시험이 같은 자리를 두 번 알린다");
  assert.deepEqual(check(), { unexpected: [], stale: BASELINE });
  const [known] = BASELINE;
  for (const [why, extra] of Object.entries({
    "같은 규칙, 다른 파일": { ...known, file: "src/lib.rs" },
    "같은 규칙과 파일, 다른 코드": { ...known, code: "pub enum Other {" },
    "같은 코드가 한 번 더": { ...known, line: 99 },
    "다른 규칙": { ...known, lint: "clippy::needless_return" },
    "rustc 경고": { ...known, lint: "dead_code" },
    "규칙 없는 오류": { ...known, lint: null, level: "error" },
  })) assert.equal(check(...BASELINE, extra).unexpected.length, 1, why);
  const end = (text) => JSON.stringify({ reason: "compiler-message", message: { level: "warning", code: null, message: text, spans: [] } });
  assert.deepEqual([diagnostics(end("3 warnings emitted")).length, diagnostics(end("자리 없는 경고")).length], [0, 1]);
});

test("릴리스: 네 플랫폼을 설치기가 찾는 이름으로 만들고, 쓰기 권한은 올리는 작업에만 준다", () => {
  const release = load("release.yml"), { build, publish } = release.jobs;
  assert.deepEqual(release.on, { push: { tags: ["v[0-9]+.[0-9]+.[0-9]+"] } });
  const platforms = { "win-x64": ["win32", "x64"], "linux-x64": ["linux", "x64"], "macos-arm64": ["darwin", "arm64"], "macos-x64": ["darwin", "x64"] };
  assert.deepEqual(Object.fromEntries(build.strategy.matrix.include.map((row) => [row.target, row.asset])), Object.fromEntries(Object.entries(platforms).map(([target, platform]) => [target, engineAssetName(...platform)])));
  assert.deepEqual([build.permissions, publish.permissions, publish.needs], [undefined, { contents: "write" }, "build"]);
  assert.match(scripts(build), /cargo build --release --locked/);
  const run = scripts(publish);
  for (const text of ["engine-prebuilt.mjs --pin dist", "sha256sum", "dist/prebuilt.json", "gh release"]) assert.ok(run.includes(text), text);
  const commands = run.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(commands, /--clobber/, "고정한 해시와 어긋나지 않게 올린 파일을 덮지 않는다");
});

test("두 워크플로는 같은 Rust 판과 같은 액션 커밋을 쓴다", () => {
  const flows = files.map(load), pins = new Map();
  assert.equal(new Set(flows.map((flow) => flow.env.RUST_TOOLCHAIN)).size, 1);
  for (const { uses } of flows.flatMap((flow) => Object.values(flow.jobs)).flatMap((job) => job.steps)) {
    if (!uses) continue;
    const [name, commit] = uses.split("@");
    assert.equal(pins.get(name) ?? commit, commit, name);
    pins.set(name, commit);
  }
});

test("파서: 깨진 YAML 은 줄 번호와 함께 거절한다", () => {
  assert.deepEqual(parseYaml('a: 1\n"b c": [x, "y, z"] # 주석\nlist:\n- k: v\n  w: "q: r"\n- |\n  one\n\n  two\nempty:\n'), { a: 1, "b c": ["x", "y, z"], list: [{ k: "v", w: "q: r" }, "one\n\ntwo\n"], empty: null });
  assert.equal(parseYaml("a: >-\n  one\n  two\n").a, "one two");
  for (const [text, line] of [["a:\n\tb: 1", 2], ["a: 1\na: 2", 2], ["a:\n  b: 1\n c: 2", 3], ["a: 'x", 1], ["a: [x", 1], ["a: b: c", 1], ["a: 1\n- b", 2], ["a\n", 1], ["a: {b: 1}", 1], ["a: *x", 1]]) {
    assert.throws(() => parseYaml(text), new RegExp(`YAML ${line}행`), text);
  }
});

test("검사: 구조가 틀린 워크플로를 통과시키지 않는다", () => {
  const broken = {
    "모르는 키": (flow) => { flow.jobs.test["run-on"] = "x"; },
    "움직이는 태그": (flow) => { flow.jobs.test.steps[0].uses = "actions/checkout@v7"; },
    "끼워 넣은 표현식": (flow) => { flow.jobs.test.steps.at(-1).run = "echo ${{ github.head_ref }}"; },
    "없는 파일": (flow) => { flow.jobs.test.steps.at(-1).run = "node scripts/none.mjs"; },
    "없는 작업": (flow) => { flow.jobs.test.needs = "none"; },
    "넓은 권한": (flow) => { flow.permissions = { contents: "write" }; },
  };
  for (const [why, change] of Object.entries(broken)) {
    const flow = load("ci.yml");
    change(flow);
    assert.throws(() => validate(flow, "ci.yml"), assert.AssertionError, why);
  }
});
