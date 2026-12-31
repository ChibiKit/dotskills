// node --test plugins/modular-build/tests/split.test.mjs
// split.py 는 조각 폴더를 영구 삭제하지 않는다 — revert·실패한 apply --force 모두 .modular-build-backup/ 로 옮긴다(2026-11-07 재리뷰 CRITICAL).
// 임시 폴더(ACCEPT_TMP 또는 OS 임시 폴더) 안에서만 돈다. 파이썬은 PYTHON 환경변수, 없으면 python.
// split.py 는 선택 확장이라 파이썬 3.9+ 가 없으면 이유를 남기고 건너뛴다. PYTHON 을 직접 정했으면 건너뛰지 않고 실패한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SPLIT = path.join(HERE, "..", "scripts", "split.py");
const PY = process.env.PYTHON || "python";
const base = process.env.ACCEPT_TMP || os.tmpdir();
const usable = spawnSync(PY, ["-c", "import sys; sys.exit(sys.version_info < (3, 9))"], { stdio: "ignore" }).status === 0;
const skip = !usable && !process.env.PYTHON && "파이썬 3.9 이상이 없습니다(split.py 는 선택 확장)";

const SRC = [
  "import os",
  "",
  "",
  "def alpha():",
  "    return os.sep + 'a'",
  "",
  "",
  "def beta():",
  "    return 'b'",
  "",
].join("\n");

function setup() {
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "split-test-"));
  const file = path.join(dir, "sample.py");
  fs.writeFileSync(file, SRC);
  const parts = path.join(dir, "sample_parts");
  const bdir = path.join(dir, ".modular-build-backup");
  const run = (args, extraEnv = {}) => spawnSync(PY, [SPLIT, ...args], {
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", ...extraEnv },
  });
  const stashes = (suffix = "sample_parts") => (fs.existsSync(bdir) ? fs.readdirSync(bdir) : [])
    .filter(n => new RegExp(`^\\d{8}T\\d{6}Z-${suffix}(-\\d+)?$`).test(n)).map(n => path.join(bdir, n));
  return { dir, file, parts, bdir, run, stashes, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const ok = (r, code = 0) => assert.equal(r.status, code, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);

test("apply writes a manifest; revert restores the original and moves _parts to the backup instead of deleting it", { skip }, () => {
  const t = setup();
  try {
    ok(t.run(["apply", t.file]));
    assert.ok(fs.existsSync(path.join(t.parts, ".modular-build-manifest.json")), "apply 가 매니페스트를 남긴다");
    const man = JSON.parse(fs.readFileSync(path.join(t.parts, ".modular-build-manifest.json"), "utf8"));
    assert.match(man.files["alpha.py"], /^[0-9a-f]{64}$/);
    assert.ok(man.files["../sample.py"], "shim 도 매니페스트에 있다");
    const shim = fs.readFileSync(t.file, "utf8");

    const r = t.run(["revert", t.file]);
    ok(r);
    assert.equal(fs.readFileSync(t.file, "utf8"), SRC, "원본으로 되돌린다");
    assert.ok(!fs.existsSync(t.parts), "원래 자리에서는 치운다");
    const st = t.stashes();
    assert.equal(st.length, 1, "조각 폴더는 백업으로 옮긴다");
    assert.ok(fs.existsSync(path.join(st[0], "alpha.py")));
    assert.equal(fs.readFileSync(path.join(st[0], "sample.py.shim"), "utf8"), shim, "되돌리기 전 shim 도 남긴다");
    assert.ok(r.stdout.includes(st[0]), "백업 경로를 출력한다");
  } finally { t.cleanup(); }
});

test("revert refuses (exit 1) when a piece was edited after apply, and --yes still moves it to the backup", { skip }, () => {
  const t = setup();
  try {
    ok(t.run(["apply", t.file]));
    const alpha = path.join(t.parts, "alpha.py");
    fs.appendFileSync(alpha, "\n# 손으로 고친 줄\n");
    fs.writeFileSync(path.join(t.parts, "extra.py"), "x = 1\n");

    const r = t.run(["revert", t.file]);
    ok(r, 1);
    assert.match(r.stdout, /고쳐짐\s+alpha\.py/);
    assert.match(r.stdout, /추가됨\s+extra\.py/);
    assert.match(r.stdout, /--yes/);
    assert.ok(fs.existsSync(alpha), "거부하면 아무것도 건드리지 않는다");
    assert.notEqual(fs.readFileSync(t.file, "utf8"), SRC, "shim 도 그대로다");
    assert.equal(t.stashes().length, 0);

    const y = t.run(["revert", t.file, "--yes"]);
    ok(y);
    assert.equal(fs.readFileSync(t.file, "utf8"), SRC);
    const st = t.stashes();
    assert.equal(st.length, 1);
    assert.match(fs.readFileSync(path.join(st[0], "alpha.py"), "utf8"), /손으로 고친 줄/, "고친 조각이 백업에 남는다");
  } finally { t.cleanup(); }
});

test("revert refuses when _parts has no manifest unless --yes", { skip }, () => {
  const t = setup();
  try {
    ok(t.run(["apply", t.file]));
    fs.rmSync(path.join(t.parts, ".modular-build-manifest.json"));
    ok(t.run(["revert", t.file]), 1);
    assert.ok(fs.existsSync(t.parts));
    ok(t.run(["revert", t.file, "--yes"]));
    assert.equal(t.stashes().length, 1);
  } finally { t.cleanup(); }
});

test("a failed apply --force keeps the pre-existing _parts in the backup and restores it", { skip }, () => {
  const t = setup();
  try {
    fs.mkdirSync(t.parts);
    fs.writeFileSync(path.join(t.parts, "old.py"), "OLD = 'keep me'\n");

    ok(t.run(["apply", t.file]), 1);   // --force 없이 멈춘다
    assert.equal(t.stashes().length, 0);

    const r = t.run(["apply", t.file, "--force"], { SPLIT_TEST_FAIL_WRITE: "beta.py" });
    ok(r, 1);
    assert.equal(fs.readFileSync(t.file, "utf8"), SRC, "원본을 복원한다");
    const st = t.stashes();
    assert.equal(st.length, 1, "기존 폴더는 백업으로 옮겨져 남는다");
    assert.equal(fs.readFileSync(path.join(st[0], "old.py"), "utf8"), "OLD = 'keep me'\n");
    assert.equal(t.stashes("sample_parts-failed").length, 1, "반쯤 쓴 조각도 지우지 않고 옮긴다");
    assert.equal(fs.readFileSync(path.join(t.parts, "old.py"), "utf8"), "OLD = 'keep me'\n", "기존 조각을 제자리에 되살린다");
    assert.ok(!fs.existsSync(path.join(t.parts, "alpha.py")));

    // 성공한 --force 도 기존 폴더를 덮어쓰지 않고 백업으로 옮긴다.
    ok(t.run(["apply", t.file, "--force"]));
    assert.equal(t.stashes().length, 2);
    assert.ok(fs.existsSync(path.join(t.parts, "alpha.py")));
    assert.ok(!fs.existsSync(path.join(t.parts, "old.py")));
  } finally { t.cleanup(); }
});
