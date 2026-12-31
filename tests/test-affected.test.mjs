// 고른 시험에 빠진 것이 없는지, 확신할 수 없는 변경에서 전체로 넓히는지를 임시 저장소의 실제 커밋과 작업 폴더로 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planAffected } from "../scripts/lib/affected/plan.mjs";
import { isRevision } from "../scripts/lib/affected/git.mjs";
import { JS, PYTHON, RUST, crate, full, repository, scoped, targets } from "./support/affected-repo.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const CLI = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));
const noCargo = spawnSync("cargo", ["--version"], { windowsHide: true }).status !== 0 && "cargo 가 없습니다";

test("세 언어가 섞인 저장소에서 바뀐 모듈의 시험만 고르고 전이 의존을 빠뜨리지 않는다", { skip: noCargo }, (t) => {
  const { root, commit, write, git, plan } = repository(t, { ...JS, ...PYTHON, ...RUST });
  write({ "src/a.js": "export const a = 2;\n" });
  commit();
  write({ "src/other.js": "dirty" });
  const js = planAffected({ root, base: "HEAD^", head: "HEAD", explain: true });
  git("reset", "-q", "--hard");
  scoped(js, ["tests/c.test.js"]);
  assert.deepEqual(js.changedFiles, ["src/a.js"], "head 를 주면 커밋한 것만 본다");
  assert.deepEqual(js.affected.js[0].trail, [{ node: "src/a.js", via: "changed" }, { node: "src/b.js", via: "import" }, { node: "tests/c.test.js", via: "import" }]);
  assert.deepEqual([js.skippedUnits, js.totalUnits, js.skipRatio], [9, 10, 0.9]);
  assert.deepEqual(js.commands, [{ cwd: ".", argv: ["node", "--test", "tests/c.test.js"] }]);

  scoped(plan({ "lib/pkg/a.py": "A = 2\n" }), ["pytests/test_b.py"]);
  const rust = plan({ "crates/core/src/lib.rs": "// x\n" });
  scoped(rust, ["core-x", "mid", "top", "dev"]);
  assert.deepEqual(rust.affected.rust.find(({ target }) => target === "top").trail.map(({ via }) => via), ["changed", "crate source", "dependency", "dependency", "crate"]);
  assert.deepEqual(rust.commands, [{ cwd: ".", argv: ["cargo", "test", "-p", "core-x", "-p", "dev", "-p", "mid", "-p", "top"] }]);
  scoped(plan({ "crates/mid/tests/it.rs": "// x\n" }), ["mid"]);
  scoped(plan({ "crates/lone/src/lib.rs": "// x\n", "src/other.js": "export const other = 2;\n" }), ["lone", "tests/other.test.js"]);

  const docs = plan({ "README.md": "# y\n", "docs/guide.md": "y\n" });
  assert.deepEqual([docs.mode, docs.reason, docs.skipRatio, targets(docs), docs.commands], ["none", "docs_only", 1, [], []]);
  assert.deepEqual([plan({}).mode, plan({}).reason], ["none", "no_changes"]);
});

test("공유 설정이나 읽을 수 없는 Rust 그래프에서는 전체를 고른다", { skip: noCargo }, (t) => {
  const { plan } = repository(t, { ...JS, ...RUST });
  const lock = plan({ "Cargo.lock": "version = 4\n" });
  full(lock, "shared_config_changed");
  assert.equal(targets(lock).length, 8);
  assert.deepEqual(lock.commands, [{ cwd: ".", argv: ["cargo", "test", "--workspace"] }, { cwd: ".", argv: ["npm", "test"] }]);
  full(plan({ "rust-toolchain.toml": "[toolchain]\nchannel = \"stable\"\n" }), "shared_config_changed");
  full(plan({ "Cargo.toml": `${RUST["Cargo.toml"]}[patch.crates-io]\nmid = { path = "crates/mid" }\n` }), "shared_config_changed");
  full(plan({ "crates/lone/Cargo.toml": "[package\n" }), "graph_unreadable");
  full(plan({ "crates/lone/Cargo.toml": Buffer.concat([Buffer.from(RUST["crates/lone/Cargo.toml"] + "# "), Buffer.from([0xff, 0xfe])]) }), "graph_unreadable");
  assert.equal(plan({ "crates/lone/Cargo.toml": "[package\n" }).totalUnits, null);
});

test("이름만 적은 의존도 [patch] 로 바뀔 수 있어 저장소 안 크레이트와 잇고, 다른 언어가 부르는 크레이트는 전체로 넓힌다", { skip: noCargo }, (t) => {
  const { plan } = repository(t, { ...JS, ...RUST,
    "Cargo.toml": `${RUST["Cargo.toml"]}[patch.crates-io]\ncore-x = { path = "crates/core" }\n`,
    "crates/mid/Cargo.toml": crate("mid", '[dependencies]\ncore-x = "0.1"\n'),
    "crates/lone/Cargo.toml": crate("lone", '[lib]\ncrate-type = ["cdylib"]\n'),
    "crates/after/src/lib.rs": 'const X: &str = include_str!("../../../shared/x.txt");\n', "shared/x.txt": "1",
  });
  scoped(plan({ "crates/core/src/lib.rs": "// x\n" }), ["core-x", "mid", "top", "dev"]);
  scoped(plan({ "shared/x.txt": "2" }), ["after"]);
  full(plan({ "crates/lone/src/lib.rs": "// x\n" }), "unknown_change");
});

test("JS·Python 의 공유 설정·도우미와 덮는 시험을 모르는 변경은 전체를 고른다", (t) => {
  const { plan, root, git, write, commit } = repository(t, { ...JS, ...PYTHON,
    "tests/helper.js": "export const h = 1;\n", "tests/fixtures/x.json": "{}", "tests/h.test.js": 'import "./helper.js";\n',
    "vitest.config.js": 'export default { test: { setupFiles: ["./setup.js"] } };\n', "setup.js": 'import "./src/seed.js";\n', "src/seed.js": "",
    "pytests/conftest.py": "import pkg.z\n",
  });
  // 한 번에 바꾸고 파일마다 사유를 본다. 하나라도 있으면 전체가 된다.
  const each = (files, reason) => {
    const answer = plan(Object.fromEntries(files.map((file) => [file, file === "package.json" ? '{"name":"y"}' : "\n"])));
    full(answer, reason);
    assert.deepEqual(answer.details.map(({ code, file }) => [code, file]), [...files].sort().map((file) => [reason, file]));
  };
  each(["package.json", "package-lock.json", "pnpm-lock.yaml", "tsconfig.build.json", "vitest.config.js", "jest.config.ts", ".github/workflows/ci.yml",
    "tests/helper.js", "tests/fixtures/x.json", "tests/fixtures/new.md",
    "pytests/conftest.py", "pyproject.toml", "pytest.ini", "setup.cfg", "setup.py", "requirements-dev.txt"], "shared_config_changed");
  each(["setup.js"], "shared_config_changed");
  each(["src/seed.js"], "shared_config_changed");
  each(["data.bin", "src/unused.js", "Makefile", ".gitignore"], "unknown_change");
  full(plan({ "tests/helper.js": "\n" }), "shared_config_changed");
  full(plan({ "src/unused.js": "\n" }), "unknown_change");
  full(plan({ "package.json": "{" }), "graph_unreadable");
  full(plan({ "src/a.js": Buffer.from([0xff]) }), "graph_unreadable");
  full(plan({ "lib/pkg/a.py": "x = '''" }), "graph_unreadable");
  scoped(plan({ "lib/pkg/z.py": "Z = 2\n" }), ["pytests/test_b.py", "pytests/test_z.py"]);
  for (const range of [{ base: "no-such-ref" }, { head: "no-such-ref" }, { base: undefined }]) full(planAffected({ root, base: "HEAD", ...range }), "git_diff_failed");
  write({ "vitest.config.js": "export default await import(process.env.SETUP);\n" });
  commit();
  full(plan({ "src/a.js": "// x\n" }), "dynamic_import");
  write({ "vitest.config.js": 'export default await import("./dist/setup.js");\n' });
  commit();
  assert.match(plan({ "lib/x.js": "", "src/a.js": "// x\n" }).details.find(({ file }) => file === "src/a.js").why, /was not found/);
  const outside = createTempDir("affected-none-");
  t.after(() => removeTempDir(outside));
  full(planAffected({ root: outside }), "git_diff_failed");
  // 링크를 만들 권한이 없어도 색인에는 링크를 넣을 수 있다.
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "a.js", encoding: "utf8" }).trim();
  git("update-index", "--add", "--cacheinfo", `120000,${blob},src/link.js`);
  git("commit", "-qm", "link");
  full(planAffected({ root, head: "HEAD" }), "graph_unreadable");
});

test("빈칸·한글·매우 긴 경로를 그대로 다룬다", (t) => {
  const long = `${Array.from({ length: 5 }, (_, i) => `${i}`.repeat(70)).join("/")}/모듈.js`;
  const { root, git, write, plan } = repository(t, { ...JS, "src/한글 모듈 é.js": "", "tests/한글 시험.test.js": 'import "../src/한글 모듈 é.js";\n' });
  const korean = plan({ "src/한글 모듈 é.js": "// x\n" });
  scoped(korean, ["tests/한글 시험.test.js"]);
  assert.deepEqual(korean.changedFiles, ["src/한글 모듈 é.js"]);
  // 300바이트가 넘는 경로는 Windows 작업 폴더에 못 만들 수 있어 커밋에만 넣는다.
  assert.ok(Buffer.byteLength(long) > 300);
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "", encoding: "utf8" }).trim();
  execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: root, input: `100644 ${blob}\t${long}\0` });
  write({ "tests/long.test.js": `import "../${long}";\n` });
  git("add", "tests/long.test.js");
  git("commit", "-qm", "long");
  const deep = planAffected({ root, head: "HEAD" });
  scoped(deep, ["tests/long.test.js"]);
  assert.deepEqual(deep.changedFiles, [long, "tests/long.test.js"].sort());
});

test("리비전 자리에 넣은 옵션·셸 기호를 거부하고, 없는 리비전은 전체로 답한다", (t) => {
  const { root } = repository(t, JS), pwned = path.join(root, "pwned");
  const bad = [`--output=${pwned}`, "-O", "--upload-pack=x", "HEAD..HEAD", "HEAD;echo", "$(id)", "`id`", "a b", "a\nb", "a|b", "", ":/x"];
  for (const ref of bad) assert.equal(isRevision(ref), false, ref);
  for (const ref of ["HEAD", "HEAD~2", "main^2", "v1.0", "feat/기능", "origin/a-b", "HEAD@{1}"]) assert.equal(isRevision(ref), true, ref);
  const run = (...args) => spawnSync(process.execPath, [CLI, "test-affected", "--root", root, ...args], { encoding: "utf8", windowsHide: true });
  for (const args of [[`--base=${bad[0]}`], ["--head=-O"], ["--base", "--json"], ["--base=HEAD;echo"], ["extra"], ["--nope"]]) {
    const { status, stdout, stderr } = run(...args);
    assert.deepEqual([status, stdout], [2, ""], args.join(" "));
    assert.match(stderr, /test-affected/);
  }
  assert.equal(fs.existsSync(pwned), false);
  const missing = run("--base", "no-such-ref", "--json");
  assert.equal(missing.status, 0, missing.stderr);
  assert.deepEqual([JSON.parse(missing.stdout).mode, JSON.parse(missing.stdout).reason], ["full", "git_diff_failed"]);
  assert.match(run("--base", "no-such-ref").stdout, /full \(git_diff_failed\)[\s\S]*Run every test/);
});
