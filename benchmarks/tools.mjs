/**
 * tools — 지도 검색, 영향받는 시험 고르기, eval-gate, 카드, 도움말을 잰다. run-bench 가 부른다.
 * 이 저장소의 복제본과 만들어 낸 작은 프로젝트만 쓴다. 바이트 수와 고른 시험 수는 같은 커밋이면 항상 같다.
 */
import fs from "node:fs";
import path from "node:path";

const QUERIES = [["createScanner"], ["hook", "bridge"], ["tmpclean", "session", "state"], ["module", "map", "check"], ["decision", "store", "search"]];
const MODULES = 10, SHARED_BY = 3;

export function benchTools({ root, base, engine, run, times, check }) {
  const git = (dir, ...args) => run("git", ["-C", dir, "-c", "user.name=bench", "-c", "user.email=bench@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args]).stdout;
  const clone = path.join(base, "clone"), cli = path.join(clone, "scripts", "cli.mjs");
  git(root, "clone", "--quiet", "--depth", "1", "--no-tags", `file://${root.replaceAll("\\", "/").replace(/^(?!\/)/, "/")}`, clone);
  const size = (name) => fs.statSync(path.join(clone, name)).size;

  const db = path.join(base, "map.db");
  run(engine, ["map", "index", "--root", clone, "--db", db]);
  const query = (words) => run(engine, ["map", "query", ...words, "--root", clone, "--db", db, "--with-guide"]);
  const answers = QUERIES.map((words) => ({ words, text: query(words).stdout }));
  check("map query 가 모두 답과 카드 위치를 냄", answers.every(({ text }) => text.includes("Guide: GUIDE.md")));
  const sized = answers.map(({ words, text }) => ({ words, bytes: Buffer.byteLength(text) })).sort((a, b) => a.bytes - b.bytes);
  const middle = sized[Math.floor(sized.length / 2)], mapBytes = size("MODULE_MAP.md");
  // 표는 크기와 시간을 한 행에 적으므로, 크기가 중앙값인 바로 그 질의의 시간을 잰다.
  const map = { mapBytes, queries: sized.length, min: sized[0].bytes, median: middle.bytes, max: sized.at(-1).bytes, time: times(20, () => query(middle.words).ms) };
  map.savedPercent = (1 - map.median / mapBytes) * 100;

  // 두 시간 모두 eval-gate 를 부른 것이고 커밋만 다르다. trigger(스킬 변경, 모든 묶음 실행)는 커밋마다 시험을 다 돌릴 때의 비용, skip(문서만 변경)은 건너뛸 때의 비용이다.
  const commit = (file) => { fs.appendFileSync(path.join(clone, file), "\n"); git(clone, "commit", "--quiet", "-am", `bench: ${file}`); };
  const gate = () => { const result = run(process.execPath, [cli, "eval-gate", "--json"], { cwd: clone }); return { ms: result.ms, ...JSON.parse(result.stdout) }; };
  commit("CHANGELOG.md");
  check("eval-gate 는 문서만 바뀌면 건너뜀", gate().skipped);
  const skip = times(10, () => gate().ms);
  commit("skills/visual-briefing/SKILL.md");
  const ran = gate();
  check("eval-gate 는 스킬이 바뀌면 돌고 통과함", ran.triggered && ran.failed === 0 && ran.passed > 0);
  const evalGate = { skip, trigger: times(3, () => gate().ms), suites: ran.passed, testFiles: ran.cases.flatMap(({ files }) => files).length };

  return { map, affected: benchAffected({ base, cli, git, run, check }), evalGate, guideBytes: size("GUIDE.md"), help: times(20, () => run(process.execPath, [cli, "--help"]).ms) };
}

/** 모듈 10개와 시험 10개. 시험 셋은 shared.mjs 도 쓴다. */
function benchAffected({ base, cli, git, run, check }) {
  const dir = path.join(base, "sample"), write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"));
  write("README.md", "# Sample\n");
  write("src/shared.mjs", "export const one = 1;\n");
  for (let i = 0; i < MODULES; i++) {
    write(`src/m${i}.mjs`, `${i < SHARED_BY ? 'import { one } from "./shared.mjs";\n' : "const one = 1;\n"}export const value = one + ${i};\n`);
    write(`tests/m${i}.test.mjs`, `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { value } from "../src/m${i}.mjs";\ntest("m${i}", () => assert.equal(value, ${i + 1}));\n`);
  }
  git(dir, "init", "--quiet");
  const save = () => { git(dir, "add", "-A"); git(dir, "commit", "--quiet", "-m", "sample"); };
  save();
  const plan = (name, file, expected) => {
    const before = fs.readFileSync(path.join(dir, file), "utf8");
    write(file, `${before}\n`);
    const { mode, totalUnits, skippedUnits } = JSON.parse(run(process.execPath, [cli, "test-affected", "--root", dir, "--base", "HEAD", "--json"]).stdout);
    write(file, before);
    check(`test-affected: ${name}`, mode === expected[0] && totalUnits - skippedUnits === expected[1]);
    return { name, mode, selected: totalUnits - skippedUnits, total: totalUnits };
  };
  const rows = [
    plan("Documentation only", "README.md", ["none", 0]),
    plan("One module", "src/m9.mjs", ["affected", 1]),
    plan("A module that three others import", "src/shared.mjs", ["affected", SHARED_BY]),
  ];
  write("src/m9.mjs", "const name = \"./shared.mjs\";\nconst { one } = await import(name);\nexport const value = one + 9;\n");
  save();
  return [...rows, plan("One module, after another loads a module by a computed name", "src/m5.mjs", ["full", MODULES])];
}
