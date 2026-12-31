// node --test tests/tmpc1-test-all.test.mjs
// tmpc1 계약 2/3: scripts/test-all.mjs 의 runTests 는 실행마다 새 임시 루트를 만들어 자식 시험에 TEMP·TMP·TMPDIR·ACCEPT_TMP·
// CHECKLIST_TMP·DOC_CODE_TMP·DOTSKILLS_TEST_TMP 로 알리고, 끝나면(성공·실패 모두) 지운다. 구현 과제는 이 파일을 고칠 수 없다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "test-all.mjs");
const mod = () => import(pathToFileURL(SCRIPT).href);
const OUTER = process.env.ACCEPT_TMP || process.env.CHECKLIST_TMP || os.tmpdir();
fs.mkdirSync(OUTER, { recursive: true });
const WORK = fs.mkdtempSync(path.join(OUTER, "tmpc1-ta-"));
after(() => fs.rmSync(WORK, { recursive: true, force: true }));

const ENV_KEYS = ["TEMP", "TMP", "TMPDIR", "ACCEPT_TMP", "CHECKLIST_TMP", "DOC_CODE_TMP", "DOTSKILLS_TEST_TMP"];

/** 가짜 저장소: 시험 파일 하나가 os.tmpdir() 아래 폴더를 만들고 받은 환경변수를 REPORT 파일에 적는다. */
function fixture(name, { fail = false } = {}) {
  const root = fs.mkdtempSync(path.join(WORK, `${name}-`));
  const body = `
    import fs from "node:fs"; import os from "node:os"; import path from "node:path";
    const made = fs.mkdtempSync(path.join(os.tmpdir(), "zz-"));
    fs.mkdirSync(path.join(made, "a", "b"), { recursive: true });
    fs.writeFileSync(path.join(made, "a", "b", "f.txt"), "x");
    const keys = ${JSON.stringify(ENV_KEYS)};
    fs.writeFileSync(process.env.REPORT, JSON.stringify({ made, tmpdir: os.tmpdir(), env: Object.fromEntries(keys.map(k => [k, process.env[k]])) }));
    ${fail ? "process.exit(1);" : ""}
  `;
  fs.writeFileSync(path.join(root, "a.test.mjs"), body);
  return root;
}

async function run(root, envPatch = {}) {
  const { makePlan, runTests } = await mod();
  const report = path.join(WORK, `report-${path.basename(root)}.json`);
  const saved = {};
  const patch = { REPORT: report, ...envPatch };
  for (const [k, v] of Object.entries(patch)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try {
    const result = runTests(makePlan(root, ["a.test.mjs"]), { quiet: true });
    return { result, rep: fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : null };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

test("A1_run_root_is_passed_and_removed: 자식 시험은 새 임시 루트를 받고 끝나면 그 루트와 안의 폴더가 모두 사라진다", async () => {
  const outer = fs.mkdtempSync(path.join(WORK, "outer-"));
  const { result, rep } = await run(fixture("a1"), { DOTSKILLS_TEST_TMP: outer, DOTSKILLS_KEEP_TMP: undefined });
  assert.equal(result.status, 0, result.output);
  assert.ok(rep, "시험이 돌지 않았다");
  const roots = new Set(ENV_KEYS.map(k => path.resolve(rep.env[k] || "")));
  assert.equal(roots.size, 1, `일곱 변수는 모두 같은 실행 루트: ${JSON.stringify(rep.env)}`);
  const runRoot = [...roots][0];
  assert.equal(path.dirname(runRoot).toLowerCase(), path.resolve(outer).toLowerCase(), "실행 루트는 DOTSKILLS_TEST_TMP 아래");
  assert.ok(path.basename(runRoot).startsWith("dotskills-test-"), runRoot);
  assert.equal(path.resolve(rep.tmpdir).toLowerCase(), runRoot.toLowerCase(), "os.tmpdir() 도 실행 루트");
  assert.equal(fs.existsSync(rep.made), false, "시험이 만든 폴더가 남았다");
  assert.deepEqual(fs.readdirSync(outer), [], "바깥 임시 루트에 실행 루트가 남지 않는다");
});

test("A2_failing_run_is_cleaned_too: 시험이 실패해도 지운다", async () => {
  const outer = fs.mkdtempSync(path.join(WORK, "outer-"));
  const { result, rep } = await run(fixture("a2", { fail: true }), { DOTSKILLS_TEST_TMP: outer, DOTSKILLS_KEEP_TMP: undefined });
  assert.notEqual(result.status, 0, "종료 코드는 시험 결과 그대로 전달된다");
  assert.ok(rep);
  assert.equal(fs.existsSync(rep.made), false);
  assert.deepEqual(fs.readdirSync(outer), []);
});

test("A3_outer_root_falls_back_to_accept_tmp_then_os_tmpdir: DOTSKILLS_TEST_TMP 가 없으면 ACCEPT_TMP 아래", async () => {
  const accept = fs.mkdtempSync(path.join(WORK, "accept-"));
  const { result, rep } = await run(fixture("a3"), { DOTSKILLS_TEST_TMP: undefined, ACCEPT_TMP: accept, DOTSKILLS_KEEP_TMP: undefined });
  assert.equal(result.status, 0, result.output);
  assert.equal(path.dirname(path.resolve(rep.env.TEMP)).toLowerCase(), path.resolve(accept).toLowerCase());
  assert.deepEqual(fs.readdirSync(accept), []);
});

test("A4_keep_switch: DOTSKILLS_KEEP_TMP=1 이면 실행 루트를 지우지 않는다", async () => {
  const outer = fs.mkdtempSync(path.join(WORK, "outer-"));
  const { rep } = await run(fixture("a4"), { DOTSKILLS_TEST_TMP: outer, DOTSKILLS_KEEP_TMP: "1" });
  assert.ok(rep);
  assert.equal(fs.existsSync(rep.made), true, "KEEP 이면 남는다");
  assert.equal(fs.readdirSync(outer).length, 1);
});

test("A5_existing_shape_kept: 가져오기만 하면 시험이 돌지 않고, 시험 동시성 문자열은 한 곳에만 있다(tconc1 T1 유지)", async () => {
  const m = await mod();
  assert.equal(m.CONCURRENCY, m.testConcurrency());
  assert.equal(typeof m.makePlan, "function");
  assert.equal(typeof m.runTests, "function");
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.equal((src.match(/test-concurrency/g) || []).length, 1);
  assert.equal(src.charCodeAt(0) === 0xfeff, false, "BOM 금지");
  const plan = m.makePlan(ROOT, ["tests/a.test.mjs"]);
  assert.deepEqual(plan.args, ["--test", `--test-concurrency=${m.CONCURRENCY}`, "tests/a.test.mjs"], "계획의 인자 모양은 그대로");
});
