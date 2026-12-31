/** affected-repo — test-affected 시험이 쓰는 임시 저장소와 세 언어의 작은 소스. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { planAffected } from "../../scripts/lib/affected/plan.mjs";
import { createTempDir, removeTempDir } from "../../scripts/lib/tmp-cleanup.mjs";

export const crate = (name, rest = "") => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${rest}`;

export const JS = {
  "package.json": '{"name":"root","scripts":{"test":"node --test"},"dependencies":{"left-pad":"1"}}',
  "src/a.js": "export const a = 1;\n",
  "src/b.js": 'export * from "./a.js";\n',
  "src/other.js": "export const other = 1;\n",
  "tests/c.test.js": 'import test from "node:test";\nimport { a } from "../src/b.js";\n',
  "tests/other.test.js": 'import test from "node:test";\n// import "../src/a.js"\nimport { other } from "../src/other.js";\n',
};
export const PYTHON = {
  "pyproject.toml": "[project]\nname = 'x'\n",
  "lib/pkg/__init__.py": "", "lib/pkg/a.py": "A = 1\n", "lib/pkg/b.py": "from . import a\n", "lib/pkg/z.py": "Z = 1\n",
  "pytests/test_b.py": "from pkg.b import (\n    a,  # note\n)\n", "pytests/test_z.py": '"""import pkg.a"""\nimport pkg.z as z\n',
};
export const RUST = {
  "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
  "crates/core/Cargo.toml": crate("core-x"), "crates/core/src/lib.rs": "",
  "crates/mid/Cargo.toml": crate("mid", '[dependencies]\ncore-x = { path = "../core" }\n'), "crates/mid/src/lib.rs": "", "crates/mid/tests/it.rs": "",
  "crates/top/Cargo.toml": crate("top", '[dependencies]\nmid = { path = "../mid" }\n'), "crates/top/src/main.rs": "fn main() {}\n",
  "crates/dev/Cargo.toml": crate("dev", '[dev-dependencies]\nmid = { path = "../mid" }\n'), "crates/dev/src/lib.rs": "",
  "crates/after/Cargo.toml": crate("after", '[dependencies]\ndev = { path = "../dev" }\n'), "crates/after/src/lib.rs": "",
  "crates/lone/Cargo.toml": crate("lone"), "crates/lone/src/lib.rs": "",
};

export function repository(t, files) {
  const root = createTempDir("affected-");
  t.after(() => removeTempDir(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (changes) => { for (const [file, data] of Object.entries(changes)) { const to = path.join(root, file); if (data === null) fs.rmSync(to); else { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, data); } } };
  const commit = () => { git("add", "-A"); git("commit", "-qm", "fixture"); };
  git("init", "-q");
  write({ "README.md": "# x\n", "docs/guide.md": "x\n", ...files });
  commit();
  /** 변경을 적용해 계획을 받고 되돌린다. */
  const plan = (changes, options) => {
    write(changes);
    try { return planAffected({ root, base: "HEAD", explain: true, ...options }); } finally { git("add", "-A"); git("reset", "-q", "--hard"); }
  };
  return { root, git, write, commit, plan };
}
export const targets = ({ affected }) => Object.values(affected).flat().map(({ target }) => target).sort();
export const scoped = (plan, expected) => { assert.deepEqual([plan.mode, plan.reason], ["affected", "scoped"], JSON.stringify(plan.details)); assert.deepEqual(targets(plan), [...expected].sort()); };
export const full = (plan, reason) => { assert.deepEqual([plan.mode, plan.reason, plan.skippedUnits, plan.skipRatio], ["full", reason, 0, 0], JSON.stringify(plan)); };
