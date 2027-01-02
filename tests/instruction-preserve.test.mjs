// 전역 지시 파일의 사용자 글은 설치·해제·정리 어느 길에서도 남는다. 임시 홈에서만 돈다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BLOCKS, globalInstructionFiles, joinSegments, parseInstructionSegments } from "../scripts/lib/host-instructions.mjs";
import { inspectInstructions } from "../scripts/lib/instruction-findings.mjs";
import { applyPlan, buildPlan, restorePlan } from "../scripts/lib/instruction-plan.mjs";
import { describePlan, describeReport, instructionReport } from "../scripts/lib/instruction-report.mjs";
import { installMasterPrompt, removeCommonBlocks, removeHeadingSection, upsertCommonBlocks, upsertPrinciplesBlock } from "../scripts/lib/master-prompt-install.mjs";
import { disablePlugins } from "../scripts/lib/ownership.mjs";
import { tomlValue } from "../scripts/lib/toml-values.mjs";
import { ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const TEAM = "빌드 오류는 ticket 코드와 담당 팀을 함께 적는다.";
const SAMPLE = `<!-- BEGIN dotskills-memory -->\n${TEAM}\n<!-- END dotskills-memory -->`;
const OLD = "# 한국어 답변 상시 규칙 (무조건 적용 — 예외 없음)", LEGACY = "## codemap 탐색 원칙\n- `codemap query` 를 먼저 쓴다";
const put = (text, host = "codex") => upsertCommonBlocks(upsertPrinciplesBlock(text), host);
const kinds = (text) => parseInstructionSegments(text).segments.map((segment) => segment.kind);
const rulesOf = (state) => state.findings.map((finding) => [finding.rule, finding.fix]);

/** 다섯 호스트의 파일에 같은 글을 두고 설치와 해제를 차례로 돌린다. 단계마다 파일들의 글을 돌려준다. */
function everyHost({ home, env }, text) {
  const files = globalInstructionFiles({ home, env }).map(([, file]) => file), read = () => files.map((file) => fs.readFileSync(file, "utf8"));
  write(path.join(home, ".grok", "config.toml"), "compat.claude.agents = false");
  for (const file of files) write(file, text);
  const installed = installMasterPrompt({ root: ROOT, home, env }), after = read();
  const removed = disablePlugins({ root: ROOT, home, env, plugins: new Set(["master-prompt"]) });
  return { installed, after, removed, last: read() };
}

test("A01: 남의 블록 안에 든 예시는 설치도 해제도 지우지 않고, 손상된 자리를 알린다", () => sandbox((box) => {
  const nested = `<!-- BEGIN team -->\n팀 지침\n${SAMPLE}\n팀 끝\n<!-- END team -->\n`;
  const { installed, after, removed, last } = everyHost(box, nested);
  assert.equal(installed.ok, false);
  for (const text of [...after, ...last]) assert.equal(text, nested);
  assert.equal(removed.problems.length, 5);
  for (const problem of removed.problems) assert.match(problem, /unclosed-begin:team@L1/);
  for (const text of [`<!-- BEGIN team -->\n${SAMPLE}\n`, `${SAMPLE}\n<!-- END team -->\n`]) assert.throws(() => removeCommonBlocks(text), { code: "BROKEN_MARKER" }, text);
}));

test("A01: ASCII 밖의 이름이나 콜론이 든 바깥 블록 속 예시도 지우지 않는다", () => sandbox((box) => {
  for (const name of ["team:rules", "팀 규칙"]) for (const [bom, eol] of [["", "\n"], ["\uFEFF", "\r\n"]]) {
    const nested = bom + `<!-- BEGIN ${name} -->\n<!-- BEGIN dotskills-memory -->\nKEEP-TEAM\n<!-- END dotskills-memory -->\n<!-- END ${name} -->\n`.replaceAll("\n", eol);
    const { installed, after, removed, last } = everyHost(box, nested), label = JSON.stringify([name, eol]);
    assert.equal(installed.ok, false, label);
    for (const text of [...after, ...last]) assert.equal(text, nested, label);
    assert.equal(removed.problems.length, 5, label);
    for (const problem of removed.problems) assert.ok(problem.includes(`unclosed-begin:${name}@L1`), problem);
  }
}));

// [여는 표시 뒤, BEGIN·END 뒤, 닫는 표시 앞] 의 빈칸
for (const [where, gaps] of [["BEGIN·END 뒤 탭", [" ", "\t", " "]], ["닫는 표시 앞 탭", [" ", " ", "\t"]], ["여는 표시 뒤 탭", ["\t", " ", " "]], ["모두 탭", ["\t", "\t", "\t"]],
  ["BEGIN·END 뒤 여러 칸", [" ", "   ", " "]], ["닫는 표시 앞 여러 칸", [" ", " ", "   "]], ["여는 표시 뒤 여러 칸", ["   ", " ", " "]], ["탭과 공백 섞기", [" \t", "\t ", " \t "]]]) {
  test(`A01: 바깥 마커의 빈칸이 달라도 속의 블록을 남긴다 (${where})`, () => sandbox((box) => {
    const [lead, mid, tail] = gaps, marker = (kind) => `<!--${lead}${kind}${mid}team${tail}-->`;
    for (const [bom, eol] of [["", "\n"], ["\uFEFF", "\r\n"]]) {
      const nested = bom + `${marker("BEGIN")}\n<!-- BEGIN dotskills-memory -->\nKEEP-TEAM\n<!-- END dotskills-memory -->\n${marker("END")}\n`.replaceAll("\n", eol);
      const { installed, after, removed, last } = everyHost(box, nested), label = JSON.stringify([where, eol]);
      assert.equal(installed.ok, false, label);
      for (const text of [...after, ...last]) assert.equal(text, nested, label);
      assert.equal(removed.problems.length, 5, label);
      for (const problem of removed.problems) assert.ok(problem.includes("unclosed-begin:team@L1"), problem);
    }
  }));
}

test("A02: 들여쓴 코드 예시 속의 마커는 글이다", () => sandbox((box) => {
  for (const indent of ["    ", "\t", "  \t", "        "]) for (const eol of ["\n", "\r\n"]) {
    const text = `# 지침 예시\n\n${SAMPLE.replace(/^/gm, indent)}\n\n# 다음\nkeep\n`.replaceAll("\n", eol);
    assert.deepEqual(kinds(text), ["manual", "manual"], JSON.stringify(indent));
    assert.ok(put(text).endsWith(text), JSON.stringify(indent));
    assert.equal(removeCommonBlocks(put(text)), text);
  }
  // 세 칸까지는 들여쓴 코드가 아니다.
  assert.deepEqual(kinds(SAMPLE.replace(/^/gm, "   ")), ["owned"]);
  const text = `# 지침 예시\n\n${SAMPLE.replace(/^/gm, "    ")}\n\n# 다음\nkeep\n`, { installed, after, removed, last } = everyHost(box, text);
  assert.deepEqual([installed.ok, removed.problems], [true, []]);
  for (const item of after) assert.ok(item.endsWith(text));
  for (const item of last) assert.equal(item, text);
}));

test("A03: 밑줄로 적은 제목에서 절이 나뉜다", () => {
  const titles = (text) => parseInstructionSegments(text).segments.map((segment) => segment.heading);
  for (const line of ["---------", "===", "-", "   ----  "]) for (const eol of ["\n", "\r\n"]) {
    const keep = ["프로젝트 빌드 순서", line, TEAM, ""].join(eol);
    for (const gap of ["", eol]) assert.equal(removeHeadingSection(`# A${eol}지울 글${eol}${eol}${gap}${keep}`, "# A"), keep, JSON.stringify(line));
    assert.ok(put(`${OLD}${eol}${eol}${keep}`).endsWith(keep));
  }
  // 문단이 여러 줄이면 모두 제목이다. 목록에 이어 쓴 줄도 덜 지우는 쪽으로 나눈다.
  assert.deepEqual(titles("# A\n\n둘째\n셋째\n---\n글\n"), ["# A", "둘째\n셋째\n---"]);
  assert.equal(removeHeadingSection("# A\n- 지울 글\n빌드 순서\n---\n남을 글\n", "# A"), "빌드 순서\n---\n남을 글\n");
  // 빈 줄·목록·인용·코드 아래의 줄은 제목이 아니라 가로줄이다.
  for (const body of ["글\n\n---\n글", "- 항목\n---", "1. 항목\n---", "> 인용\n---", "```\n글\n---\n```", "    코드\n---", "글\n- - -"]) assert.deepEqual(titles(`# A\n\n${body}\n`), ["# A"], body);
  for (const text of ["제목\n===", "제목\n===\n", "\uFEFF제목\r\n===\r\n글", "---\nname: a\n---\n글\n", "글\n===\n---\n===\n"]) assert.equal(joinSegments(parseInstructionSegments(text)), text);
});

test("A03: 설치와 골라서 정리하기가 밑줄 제목의 절을 남기고, 되돌리면 원문이 된다", () => sandbox((box) => {
  const keep = `프로젝트 빌드 순서\n-----------------\n${TEAM}\n\n## 다음\n다음 지침\n`, { home, env, at, dot } = box;
  for (const text of everyHost(box, `${OLD}\n\n${keep}`).after) assert.ok(text.endsWith(keep) && !text.includes(OLD));
  const file = at(".codex", "AGENTS.md"), text = `${LEGACY}\n\n${keep}`;
  write(file, text);
  const state = inspectInstructions({ home, env }), { id } = state.findings.find((finding) => finding.rule === "orphan-plugin" && finding.file === file), plan = buildPlan(state, [id]);
  const done = applyPlan(plan, { expected: plan.hash, dotHome: dot });
  assert.equal(fs.readFileSync(file, "utf8"), keep);
  assert.deepEqual(restorePlan(done.id, { dotHome: dot, home, env }).map((item) => item.status), ["restored"]);
  assert.equal(fs.readFileSync(file, "utf8"), text);
}));

test("A08: 예전 제목 아래에 더한 팀 규칙은 BOM·줄바꿈과 관계없이 남고, 골라야만 정리한다", () => sandbox((box) => {
  const shipped = BLOCKS[1].body("claude").split("\n").slice(1).join("\n"), security = "# 하드코딩 금지 상시 규칙 (최상위 — 예외 없음)";
  for (const bom of ["", "\uFEFF"]) for (const eol of ["\n", "\r\n"]) {
    const form = (text) => text.replaceAll("\n", eol), mine = form(`${security}\n${shipped}\n- ${TEAM}\n\n# 다음\n글\n`);
    assert.ok(put(bom + mine).endsWith(mine), JSON.stringify([bom, eol]));
    assert.equal(put(bom + mine).startsWith(bom), true);
    // 배포한 줄만 있는 절은 잃을 것이 없으므로 블록으로 합친다.
    assert.ok(!put(bom + form(`${security}\n${shipped}\n\n# 다음\n글\n`)).includes(security));
  }
  const text = `\uFEFF${OLD}\r\n- ${TEAM}\r\n`, { installed, after } = everyHost(box, text), { home, env, at } = box;
  assert.ok(installed.ok && installed.notes.filter((note) => /직접 더한 내용이 있어 남겼습니다/.test(note)).length === 5, installed.notes.join("\n"));
  for (const item of after) assert.ok(item.includes(TEAM) && item.startsWith("\uFEFF"));
  write(at(".codex", "AGENTS.md"), text);
  const state = inspectInstructions({ home, env }), codex = state.findings.filter((finding) => finding.hosts[0] === "codex");
  assert.deepEqual(codex.map((finding) => [finding.rule, finding.fix]), [["legacy-section", "select"]]);
  assert.equal(buildPlan(state).hash, null);
  assert.equal(buildPlan(state, [codex[0].id]).files[0].after, "\uFEFF");
}));

test("A04: 제목에만 적힌 은퇴 도구는 참고로만 알리고, 본문이 안내하면 골라서 지울 수 있다", () => sandbox(({ at, home, env }) => {
  const file = at(".codex", "AGENTS.md"), found = (text) => { write(file, text); return rulesOf(inspectInstructions({ home, env })); };
  assert.deepEqual(found("# `codemap` 이관 완료\n오늘부터 내장 지도를 사용합니다.\n"), [["orphan-plugin", "manual"]]);
  assert.deepEqual(found("`codemap` 이관 완료\n===\n오늘부터 내장 지도를 사용합니다.\n"), [["orphan-plugin", "manual"]]);
  assert.deepEqual(found(`${LEGACY}\n`), [["orphan-plugin", "select"]]);
}));

test("A05: 한도는 실제로 읽는 파일로 센다", () => sandbox(({ at, home, env }) => {
  write(at(".codex", "AGENTS.md"), "a".repeat(32_768)); write(at(".codex", "AGENTS.override.md"), "short");
  const report = instructionReport(inspectInstructions({ home, env }), { home }), row = describeReport(report).find((line) => line.startsWith("codex"));
  assert.match(row, /32\.8KB +5B +0% /);
  write(at(".codex", "AGENTS.override.md"), "");
  assert.match(describeReport(instructionReport(inspectInstructions({ home, env }), { home })).find((line) => line.startsWith("codex")), / 100% /);
}));

test("A06: 코드 울타리 속의 예시 명령은 진단하지 않는다", () => sandbox(({ at, home, env }) => {
  const body = "node worklog.mjs append --agent codex\nnode worklog.mjs append --agent claude\n강제 훅(exampleOnly)\n`codemap query` 와 `ghost` 스킬\n";
  const file = at(".claude", "CLAUDE.md"), rules = (text) => { write(file, text); return [...new Set(rulesOf(inspectInstructions({ home, env })).map(([rule]) => rule))].sort(); };
  for (const mark of ["~~~", "```"]) assert.deepEqual(rules(`# 예시\n${mark}md\n${body}${mark}\n`), []);
  assert.deepEqual(rules(`# 지침\n${body}`), ["claim-missing-hook", "conflict-agent", "orphan-plugin", "orphan-skill"]);
}));

test("A07: 손상된 파일을 함께 읽는 호스트를 모두 실패로 보인다", () => sandbox(({ at, home, env }) => {
  const file = at(".claude", "CLAUDE.md");
  write(file, "<!-- BEGIN dotskills-memory -->\n글\n");
  fs.symlinkSync(at(".claude"), at("linked"), "junction");
  const state = inspectInstructions({ home, env: { ...env, GROK_HOME: at(".grok") } }), report = instructionReport(state, { home });
  assert.equal(state.findings.filter((finding) => finding.rule === "broken-marker").length, 1);
  assert.deepEqual(report.hosts.map((host) => [host.host, host.status]), [["claude", "fail"], ["codex", "ok"], ["agy", "ok"], ["opencode", "fail"], ["grok", "fail"]]);
  // Codex 의 폴더가 Claude 의 폴더를 가리키고 그 안의 AGENTS.md 가 손상된 경우.
  write(at(".claude", "AGENTS.md"), "<!-- END x -->\n");
  fs.rmSync(at(".codex"), { recursive: true });
  fs.symlinkSync(at(".claude"), at(".codex"), "junction");
  const linked = inspectInstructions({ home, env: { ...env, GROK_HOME: at(".claude") } }).findings.find((finding) => finding.rule === "broken-marker" && finding.file.endsWith("AGENTS.md"));
  assert.deepEqual(linked.hosts, ["codex", "grok"]);
}));

test("A09: Grok 호환 설정은 TOML 의 어느 표기로 꺼도 꺼진 것이다", () => sandbox(({ at, home, env }) => {
  write(at(".claude", "CLAUDE.md"), put("", "claude")); write(at(".grok", "AGENTS.md"), put("", "grok"));
  const size = (toml) => { write(at(".grok", "config.toml"), toml); return inspectInstructions({ home, env }).reads.find((item) => item.host === "grok").effectiveFiles.length; };
  const off = ["[compat.claude]\nagents = false\n", "compat.claude.agents = false", "[compat]\nclaude = { agents = false }\n", "compat = { claude = { agents = false } } # 끔\n", "[compat]\r\nclaude = { skills = [1, { a = \"}\" }], 'agents' = false }\r\n", "\uFEFF[ compat . \"claude\" ]\nname = \"\"\"\n[x]\n\"\"\"\nagents = false\n", "[compat]\nclaude.agents=false"];
  const on = ["", "[compat]\nclaude = { agents = true }\n", "[other]\nclaude = { agents = false }\n", "# compat.claude.agents = false\n", "[[compat.claude]]\nagents = false\n", "\"compat.claude\".agents = false\n", "note = \"\"\"\ncompat.claude.agents = false\n\"\"\"\n", "[compat]\nclaude = { inner = { agents = false } }\n", "compat = {", "=\n]]}}\n[", "a = [[["];
  for (const toml of off) assert.equal(size(toml), 1, toml);
  for (const toml of on) assert.equal(size(toml), 2, toml);
}));

test("A09: 큰따옴표 키의 TOML 이스케이프는 풀어 읽고, 작은따옴표 키는 글자 그대로다", () => sandbox(({ at, home, env }) => {
  write(at(".claude", "CLAUDE.md"), put("", "claude")); write(at(".grok", "AGENTS.md"), put("", "grok"));
  const size = (key) => { write(at(".grok", "config.toml"), `compat = { claude = { ${key} = false } }\n`); return inspectInstructions({ home, env }).reads.find((item) => item.host === "grok").effectiveFiles.length; };
  for (const key of ['"agents"', String.raw`"\u0061gents"`, String.raw`"\U00000061gents"`]) assert.equal(size(key), 1, key);
  for (const key of [String.raw`'\u0061gents'`, String.raw`"\\u0061gents"`, String.raw`"\tagents"`, String.raw`"\U99999999gents"`]) assert.equal(size(key), 2, key);
  assert.equal(tomlValue(String.raw`"\"\\\b\t\n\f\r" = 1`, ['"\\\b\t\n\f\r']), "1");
}));

test("A10: 두 호스트가 같은 파일을 쓰면 계획도 적용도 한 번이다", () => sandbox((box) => {
  const { at, home, dot } = box, env = { ...box.env, GROK_HOME: at(".codex") }, file = at(".codex", "AGENTS.md");
  write(file, `<!-- BEGIN dotskills-korean -->\n옛 글\n<!-- END dotskills-korean -->\n${TEAM}\n`);
  const plan = buildPlan(inspectInstructions({ home, env }));
  assert.deepEqual(plan.files.map((item) => item.file), [file]);
  assert.equal(applyPlan(plan, { expected: plan.hash, dotHome: dot }).files.length, 1);
  assert.equal(fs.readFileSync(file, "utf8"), `${TEAM}\n`);
}));

test("A11: 겹친 권고가 지우는 구간은 한 줄로 보인다", () => sandbox(({ at, home, env }) => {
  write(at(".codex", "AGENTS.md"), `${LEGACY}\n\n## 팀\n${TEAM}\n\n${LEGACY}\n\n`);
  const state = inspectInstructions({ home, env }), ids = state.findings.filter((finding) => finding.edits).map((finding) => finding.id), plan = buildPlan(state, ids);
  const rows = describePlan(plan, state, { home }).filter((line) => /제거 +L/.test(line)), [{ before, after }] = plan.files;
  assert.equal(ids.length, 2);
  assert.deepEqual(rows.map((row) => /L\d+-\d+/.exec(row)[0]), ["L1-3", "L7-9"]);
  assert.match(rows[1], /R1,R2 .*orphan-plugin,dup-topic/);
  assert.equal(rows.reduce((sum, row) => sum + Number(/-(\d+)B/.exec(row)[1]), 0), before.bytes.length - Buffer.byteLength(after));
}));
