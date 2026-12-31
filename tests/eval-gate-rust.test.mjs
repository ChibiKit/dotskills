// Rust 훅 계약 시험만 고친 diff 도 eval-gate 가 실제 cargo 로 돌려, 비우거나 깨뜨리면 실패하는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const CLI = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));
const noCargo = spawnSync("cargo", ["--version"], { windowsHide: true }).status !== 0 && "cargo 가 없습니다";
const CONTRACTS = ["hook_cli", "hook_differential", "hook_golden"];
const WORKFLOW = "engine/tests/workflow";

function fixture(t) {
  const cwd = createTempDir("eval-gate-rust-");
  t.after(() => removeTempDir(cwd));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, stdio: "pipe" });
  const commit = (files) => {
    for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); }
    git("add", "--", ...Object.keys(files));
    git("commit", "-qm", "fixture");
  };
  const gate = (...args) => {
    const result = spawnSync(process.execPath, [CLI, "eval-gate", "--json", ...args], { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, CARGO_TARGET_DIR: path.join(cwd, "target") } });
    assert.notEqual(result.stdout, "", result.stderr);
    return { status: result.status, ...JSON.parse(result.stdout) };
  };
  git("init", "-q");
  return { commit, gate };
}

test("Rust 훅 계약 시험의 크레이트만 바뀌어도 hooks 로 분류하고, 다른 크레이트는 넘긴다", (t) => {
  const { commit, gate } = fixture(t);
  commit({ "notes.txt": "x" });
  for (const file of [...CONTRACTS.map((name) => `${name}.rs`), "main.rs", "hook_common/mod.rs", "gitrepo/mod.rs"].map((name) => `${WORKFLOW}/${name}`).concat("engine/tests/common/mod.rs")) {
    commit({ [file]: "" });
    const { triggered, changedDomains } = gate("--dry-run");
    assert.deepEqual([file, triggered, changedDomains], [file, true, ["hooks"]]);
  }
  commit({ "engine/tests/backup/main.rs": "" });
  assert.equal(gate().skipped, true);
});

test("Rust 훅 계약 시험 하나를 비우거나 깨뜨리면 rust-hooks 가 실패한다", { skip: noCargo }, (t) => {
  const { commit, gate } = fixture(t);
  const passing = "#[test]\nfn case() {}\n";
  // 이 시험은 Rust 쪽만 본다. 함께 도는 JS 묶음은 통과하는 시험으로 채운다.
  commit({
    ...Object.fromEntries(["hook-golden-contract", "decision-two-tier-hosts", "skill-size", "guide", "cli-guidance"].map((name) => [`tests/${name}.test.mjs`, 'import test from "node:test";\ntest("ok", () => {});\n'])),
    "engine/Cargo.toml": '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n', "engine/Cargo.lock": 'version = 3\n\n[[package]]\nname = "fixture"\nversion = "0.1.0"\n', "engine/src/lib.rs": "",
    [`${WORKFLOW}/main.rs`]: CONTRACTS.map((name) => `mod ${name};\n`).join(""),
    ...Object.fromEntries(CONTRACTS.map((name) => [`${WORKFLOW}/${name}.rs`, passing])),
  });
  const failures = () => { const { status, triggered, cases } = gate(); return { status, triggered, failed: cases.filter((item) => !item.passed).map((item) => item.name) }; };
  for (const name of CONTRACTS) {
    const file = `${WORKFLOW}/${name}.rs`;
    for (const text of ["", "#[test]\nfn case( {}\n"]) {
      commit({ [file]: text });
      assert.deepEqual(failures(), { status: 1, triggered: true, failed: ["rust-hooks"] }, `${name}: ${text || "empty"}`);
    }
    commit({ [file]: passing });
    assert.deepEqual(failures(), { status: 0, triggered: true, failed: [] }, `${name}: restored`);
  }
});
