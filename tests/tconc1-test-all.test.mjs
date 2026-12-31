// node --test tests/tconc1-test-all.test.mjs
// tconc1 계약(H73): 전체 node 시험의 단일 진입점 scripts/test-all.mjs.
// 이 시험은 전체 시험을 돌리지 않는다. 계획(파일 목록·동시성·루트)과 종료 코드 전달만 결정적으로 본다.
// 사고 배경: 전체 시험을 cwd/환경 변수로 대상 사본을 정해 재다가 엉뚱한 사본(main)에서 돌아 측정이 무효가 됐다(H74, 2026-11-10).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "test-all.mjs");
const norm = (p) => path.resolve(p).replace(/\\/g, "/").toLowerCase();
const mod = () => import(pathToFileURL(SCRIPT).href);
const tmp = (n) => fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), `tconc1-${n}-`));

// 저장소의 시험 파일 전수: node_modules·.git·보관본·다른 작업 사본 폴더는 건너뛴다.
function walkTests(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".dualtrack", "target"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkTests(p, out);
    else if (e.name.endsWith(".test.mjs")) out.push(path.relative(ROOT, p).replace(/\\/g, "/"));
  }
  return out;
}

test("T1_exports_and_import_does_not_run_tests: 가져오기만 해서는 시험을 돌리지 않고 동시성 상수 하나를 내보낸다", async () => {
  const t0 = Date.now();
  const m = await mod();
  assert.ok(Date.now() - t0 < 5000, "가져오기가 시험을 돌렸다");
  assert.equal(m.CONCURRENCY, m.testConcurrency(), "동시성은 이 PC 의 코어 수와 환경변수로 정한다");
  assert.equal(typeof m.makePlan, "function");
  assert.equal(typeof m.runTests, "function");
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.equal((src.match(/test-concurrency/g) || []).length, 1, "동시성 인자 문자열은 한 곳에서만 만든다");
  assert.equal(src.charCodeAt(0) === 0xfeff, false, "BOM 금지");
});

test("T2_plan_passes_concurrency_and_root_from_script_location: 계획은 정한 동시성을 넘기고 루트는 스크립트 위치다", async () => {
  const { makePlan, CONCURRENCY } = await mod();
  const plan = makePlan();
  assert.equal(norm(plan.root), norm(ROOT));
  assert.equal(plan.concurrency, CONCURRENCY);
  assert.deepEqual(plan.args.slice(0, 2), ["--test", `--test-concurrency=${CONCURRENCY}`]);
  assert.equal(plan.args.filter((a) => a.startsWith("--test-concurrency")).length, 1);
  assert.deepEqual(plan.args.slice(2), plan.files, "나머지 인자는 파일 목록 그대로");
});

test("T3_file_list_matches_repo_exactly: 계획의 파일 목록 = 저장소 *.test.mjs 전수(빠짐도 군더더기도 없다)", async () => {
  const { makePlan } = await mod();
  const listed = [...makePlan().files].map((f) => f.replace(/\\/g, "/")).sort();
  const actual = walkTests(ROOT).sort();
  assert.ok(actual.length > 50, `저장소 시험 파일 수가 이상하다: ${actual.length}`);
  assert.deepEqual(listed.filter((f) => !actual.includes(f)), [], "목록에만 있는 파일");
  assert.deepEqual(actual.filter((f) => !listed.includes(f)), [], "목록에서 빠진 시험 파일");
  assert.equal(new Set(listed).size, listed.length, "중복 없음");
  assert.ok(listed.includes("tests/tconc1-test-all.test.mjs"), "이 계약 시험도 목록에 있다");
});

test("T4_list_mode_prints_root_and_concurrency_first_line_regardless_of_cwd_and_env: --list 는 첫 줄에 루트·동시성을 찍고 cwd·환경 변수로 대상이 바뀌지 않는다", async () => {
  const { CONCURRENCY } = await mod();
  const other = tmp("cwd");
  const env = { ...process.env, H43_CWD: other, DOTSKILLS_ROOT: other, INIT_CWD: other, npm_config_prefix: other };
  const r = spawnSync(process.execPath, [SCRIPT, "--list"], { cwd: other, env, encoding: "utf8", timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split(/\r?\n/).filter(Boolean);
  const m = /^test-all: root=(.+) concurrency=(\d+)$/.exec(lines[0]);
  assert.ok(m, `첫 줄 형식: ${lines[0]}`);
  assert.equal(norm(m[1]), norm(ROOT), "루트는 스크립트가 있는 저장소");
  assert.equal(m[2], String(CONCURRENCY));
  assert.ok(lines.length > 50, "첫 줄 뒤에 파일 목록이 나온다");
  assert.ok(lines.slice(1).every((l) => l.endsWith(".test.mjs")));
  const stat = fs.readdirSync(other);
  assert.deepEqual(stat, [], "다른 cwd 에 아무것도 만들지 않는다");
});

test("T5_run_tests_propagates_exit_code_and_uses_given_root: 실패 시험이 있으면 종료 코드 ≠ 0, 모두 통과하면 0, 시험은 주어진 루트에서 돈다", async () => {
  const { CONCURRENCY, makePlan, runTests } = await mod();
  const dir = tmp("run");
  fs.writeFileSync(path.join(dir, "ok.test.mjs"), 'import t from "node:test"; t("ok", () => {});\n');
  fs.writeFileSync(path.join(dir, "bad.test.mjs"), 'import t from "node:test"; import a from "node:assert"; t("bad", () => a.equal(1, 2));\n');
  fs.writeFileSync(path.join(dir, "cwd.test.mjs"), 'import t from "node:test"; import a from "node:assert"; import fs from "node:fs"; t("cwd", () => a.ok(fs.existsSync("ok.test.mjs")));\n');
  const pass = runTests(makePlan(dir, ["ok.test.mjs", "cwd.test.mjs"]), { quiet: true });
  assert.equal(pass.status, 0, pass.output);
  const fail = runTests(makePlan(dir, ["ok.test.mjs", "bad.test.mjs"]), { quiet: true });
  assert.notEqual(fail.status, 0);
  assert.match(fail.output, /bad/);
  const plan = makePlan(dir, ["ok.test.mjs"]);
  assert.equal(norm(plan.root), norm(dir));
  assert.deepEqual(plan.args, ["--test", `--test-concurrency=${CONCURRENCY}`, "ok.test.mjs"]);
});

test("T7_concurrency_follows_cores_within_bounds: 코어 수의 절반을 2~12 안에서 쓰고, 환경변수가 있으면 그 값이다", async () => {
  const { testConcurrency } = await mod();
  assert.deepEqual([1, 2, 4, 8, 15, 24, 32, 256].map(cores => testConcurrency({ env: {}, cores })), [2, 2, 2, 4, 7, 12, 12, 12]);
  const given = value => testConcurrency({ env: { DOTSKILLS_TEST_CONCURRENCY: value }, cores: 32 });
  assert.deepEqual(["1", " 6 ", "40", "", "  "].map(given), [1, 6, 40, 12, 12]);
  for (const bad of ["0", "-1", "2.5", "abc", "1e1", "1000"]) assert.throws(() => given(bad), /DOTSKILLS_TEST_CONCURRENCY/, bad);
  const list = value => spawnSync(process.execPath, [SCRIPT, "--list"], { env: { ...process.env, DOTSKILLS_TEST_CONCURRENCY: value }, encoding: "utf8", timeout: 20000 });
  assert.match(list("3").stdout.split(/\r?\n/)[0], / concurrency=3$/);
  assert.notEqual(list("많이").status, 0, "틀린 값을 조용히 넘기지 않는다");
});

test("T6_package_json_test_script: 루트 package.json 의 test 는 test-all 을 부른다", () => {
  const p = path.join(ROOT, "package.json");
  const raw = fs.readFileSync(p);
  assert.notEqual(raw[0], 0xef, "BOM 금지");
  const pkg = JSON.parse(raw.toString("utf8"));
  assert.equal(pkg.scripts?.test, "node scripts/test-all.mjs");
  assert.equal(pkg.type, undefined, "module 형식을 바꾸지 않는다");
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});
