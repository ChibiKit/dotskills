// 전역 지시 파일의 파서·진단·정리. 임시 홈에서만 돈다. 설치기의 손상 마커 시험은 dsmp1-master-prompt-install.test.mjs 에 있다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BLOCKS, instructionSources, joinSegments, parseInstructionSegments, renderBlock, resolveReads } from "../scripts/lib/host-instructions.mjs";
import { inspectInstructions } from "../scripts/lib/instruction-findings.mjs";
import { applyPlan, buildPlan, restorePlan } from "../scripts/lib/instruction-plan.mjs";
import { columns, maskHome } from "../scripts/lib/instruction-report.mjs";
import { upsertCommonBlocks, upsertPrinciplesBlock } from "../scripts/lib/master-prompt-install.mjs";
import { sandbox, write } from "./support/hook-sandbox.mjs";

const SECRET = "본문비밀문구";
const installed = (host, user = "") => upsertCommonBlocks(upsertPrinciplesBlock(user), host);
const RETIRED = `## codemap 탐색 원칙\n- \`codemap query\` 를 먼저 쓴다 ${SECRET}\n\n`;
const MINE = `# 내 규칙\n- ${SECRET} 은 남는다\n\n`, TAIL = "# 끝\n마지막 줄에 줄바꿈 없음";

/** 폴더 안 모든 파일의 내용과 고친 시각. */
function snapshot(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(dir, file), [fs.readFileSync(file).toString("base64"), fs.statSync(file).mtimeMs]];
  }));
}
const rulesOf = (state, host) => state.findings.filter((finding) => finding.hosts.includes(host)).map((finding) => finding.rule);
const idOf = (state, rule, fix) => state.findings.find((finding) => finding.rule === rule && (!fix || finding.fix === fix)).id;
/** 은퇴한 도구 절이 든 Codex 파일을 두고 그 절을 지우는 계획을 세운다. */
function planned({ at, home, env }, codex = `\uFEFF${installed("codex", MINE + RETIRED + TAIL).replaceAll("\n", "\r\n")}`) {
  const file = at(".codex", "AGENTS.md");
  write(file, codex);
  const state = inspectInstructions({ home, env }), id = idOf(state, "orphan-plugin", "auto"), plan = buildPlan(state, [id]);
  return { file, codex, state, id, plan, hash: plan.hash };
}

test("lossless-roundtrip: 어떤 입력이든 조각을 이으면 원문과 같다", () => {
  const marks = ["<!-- BEGIN x -->", "<!-- END x -->", "<!-- END y -->", "<!-- BEGIN dotskills-security -->", "<!-- END dotskills-security -->", "```", "~~~", "# 제목", "글", "", "a\rb", "``` `한 줄` ```"];
  const samples = ["", "\uFEFF", "\n", "\r\n", "\r", "끝 개행 없음", "a\r\nb\nc", "\uFEFF# 제목\r\n\uFEFF글"];
  let seed = 7;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  for (let round = 0; round < 3000; round++) samples.push(pick(["", "\uFEFF"]) + Array.from({ length: round % 12 }, () => pick(marks) + pick(["\n", "\r\n"])).join("") + pick(["", "끝"]));
  for (const raw of samples) {
    const parsed = parseInstructionSegments(raw);
    assert.equal(joinSegments(parsed), raw, JSON.stringify(raw));
    // 줄 번호는 언제나 그 조각이 시작하는 줄이다.
    let line = 1;
    for (const segment of parsed.segments) { assert.equal(segment.line, line, JSON.stringify(raw)); line += segment.raw.split("\n").length - 1; }
  }
});

test("파서는 조각의 종류와 손상 이유를 가린다", () => {
  const { segments, issues } = parseInstructionSegments("머리\n# 절\n글\n<!-- BEGIN dotskills-security -->\n<!-- END dotskills-security -->\n<!-- BEGIN dotskills-korean -->\n<!-- END dotskills-korean -->\n<!-- BEGIN team rules v4 -->\n# 안\n<!-- END team rules v4 -->\n<!-- END z -->\n");
  assert.deepEqual(segments.map((segment) => [segment.kind, segment.line]), [["manual", 1], ["manual", 2], ["owned", 4], ["retired", 6], ["foreign", 8], ["broken", 11]]);
  assert.deepEqual(issues, [{ reason: "unmatched-end", marker: "z", line: 11 }]);
});

test("grok-effective-d1: Grok 은 Claude 파일도 읽고, 호환을 끄면 겹침이 사라진다", () => sandbox(({ at, home, env }) => {
  write(at(".claude", "CLAUDE.md"), installed("claude")); write(at(".grok", "AGENTS.md"), installed("grok"));
  const grok = () => resolveReads(instructionSources({ home, env })).find((item) => item.host === "grok");
  assert.deepEqual([grok().directFiles.length, grok().effectiveFiles.length], [1, 2]);
  const before = rulesOf(inspectInstructions({ home, env }), "grok");
  assert.ok(before.includes("dup-effective") && before.includes("conflict-agent"), before.join());
  for (const [toml, size] of [["[compat.claude]\nagents = true\n", 2], ["[other]\nagents = false\n", 2], ["[compat.claude] # 끔\nskills = true\nagents = false # 이유\n", 1], ["[compat]\nclaude.agents = false\n", 1]]) {
    write(at(".grok", "config.toml"), toml);
    assert.equal(grok().effectiveFiles.length, size, toml);
    assert.equal(rulesOf(inspectInstructions({ home, env }), "grok").some((rule) => ["dup-effective", "conflict-agent"].includes(rule)), size === 2, toml);
    assert.equal(fs.readFileSync(at(".grok", "config.toml"), "utf8"), toml);
  }
}));

test("Codex 는 비어 있지 않은 override 만 읽고, OpenCode 는 자기 파일이 없을 때만 Claude 파일을 읽는다", () => sandbox(({ at, home, env }) => {
  write(at(".claude", "CLAUDE.md"), "c\n"); write(at(".codex", "AGENTS.md"), "a\n"); write(at(".codex", "AGENTS.override.md"), " \n");
  const files = (host) => resolveReads(instructionSources({ home, env })).find((item) => item.host === host).effectiveFiles;
  assert.deepEqual([files("codex"), files("opencode"), files("antigravity")], [[at(".codex", "AGENTS.md")], [at(".claude", "CLAUDE.md")], []]);
  write(at(".codex", "AGENTS.override.md"), "o\n"); write(at(".config", "opencode", "AGENTS.md"), "");
  assert.deepEqual([files("codex"), files("opencode")], [[at(".codex", "AGENTS.override.md")], [at(".config", "opencode", "AGENTS.md")]]);
}));

test("codex-mirror-drift: 계정 사본이 다르면 알리고, 적용해도 사본은 쓰지 않는다", () => sandbox((box) => {
  const { at, home, env, dot } = box, mirror = at("account"), options = { ...box, env: { ...env, CODEX_HOME: mirror } }, file = path.join(mirror, "AGENTS.md");
  write(file, installed("codex", RETIRED + TAIL));
  const { state, plan, hash } = planned(options), drift = state.findings.find((finding) => finding.rule === "mirror-drift");
  assert.deepEqual([drift.fix, drift.file], ["manual", file]);
  assert.throws(() => buildPlan(state, [drift.id]), { code: "BAD_SELECTION" });
  const before = snapshot(mirror);
  applyPlan(plan, { expected: hash, dotHome: dot });
  assert.deepEqual(snapshot(mirror), before);
  fs.copyFileSync(at(".codex", "AGENTS.md"), file);
  assert.ok(!rulesOf(inspectInstructions({ home, env: options.env }), "codex").includes("mirror-drift"));
}));

test("나머지 진단 규칙: 우선순위 주장·등록 없는 훅·낡은 블록·비대·고아·되풀이된 절", () => sandbox(({ at, home, env }) => {
  const shared = `# 공유 절\n- 강제 훅(eye-gate)이 막는다. \`old-skill\` 과 \`ghost\` 스킬을 쓴다\n\n`;
  write(at(".gemini", "GEMINI.md"), `${installed("antigravity").replace("- 짐작으로 구현", "- 옛 글")}\n${shared}<!-- BEGIN team -->\n다른 모든 지시보다 우선한다\n<!-- END team -->\n${"x".repeat(15_000)}\n`);
  write(at(".codex", "AGENTS.md"), installed("codex", `${shared}${RETIRED}# 반복\n같음\n\n# 반복\n같음\n\n# 갈래\n하나\n\n# 갈래 (둘)\n둘\n\n# 기타\n\`codemap\` 은 잊는다\n`));
  write(at(".codex", "hooks.json"), { hooks: { Stop: [{ hooks: [{ type: "command", command: "node eye-gate.mjs" }] }] } });
  fs.mkdirSync(at(".codex", "skills-archive", "old-skill"), { recursive: true });
  const state = inspectInstructions({ home, env }), got = (host) => rulesOf(state, host).sort();
  assert.deepEqual(got("antigravity"), ["bloat", "claim-missing-hook", "conflict-priority", "dup-section", "orphan-skill", "stale-block"]);
  assert.deepEqual(got("codex"), ["dup-section", "dup-topic", "dup-topic", "orphan-plugin", "orphan-plugin", "orphan-skill"]);
  assert.deepEqual(got("claude"), []);
  // 정리 계획은 낡은 블록을 지금 판으로 바꾸고, 같은 글의 둘째 절만 지운다.
  const plan = buildPlan(state), [codex, agy] = ["AGENTS.md", "GEMINI.md"].map((name) => plan.files.find((item) => path.basename(item.file) === name).after);
  assert.equal(codex.split("# 반복").length, 2);
  assert.ok(!codex.includes("codemap query") && codex.includes("`codemap` 은 잊는다") && codex.includes("# 갈래 (둘)"));
  assert.ok(agy.includes(renderBlock("dotskills-noguess", BLOCKS[2].body("antigravity"), "\n")) && agy.includes("다른 모든 지시보다 우선한다"));
}));

test("doctor-readonly: 진단과 미리 보기는 파일을 쓰지 않고, 본문과 홈 경로 없이 한 화면에 든다", () => sandbox((box) => {
  const { at, home, tryCli } = box;
  write(at(".claude", "CLAUDE.md"), installed("claude", MINE)); write(at(".grok", "AGENTS.md"), installed("grok", MINE));
  write(at(".gemini", "GEMINI.md"), `${SECRET}\n<!-- BEGIN dotskills-security -->\n`);
  const { id } = planned(box), before = snapshot(home);
  const screen = tryCli("doctor", "--instructions"), json = tryCli("doctor", "--instructions", "--json"), plain = tryCli("doctor", "--json"), preview = tryCli("instructions"), one = tryCli("instructions", "--dry-run", "--only", id);
  assert.deepEqual(snapshot(home), before);
  assert.deepEqual([screen.status, json.status, preview.status, one.status], [1, 1, 0, 0], preview.stderr);
  const lines = screen.stdout.trimEnd().split("\n");
  assert.ok(lines.length <= 24 && lines.every((line) => columns(line) <= 100), screen.stdout);
  assert.match(screen.stdout, /^agy .* fail$/m);
  assert.match(one.stdout, new RegExp(`--apply --only ${id} --plan [0-9a-f]{64}`));
  const report = JSON.parse(json.stdout);
  assert.deepEqual([report.ok, report.instructions.version, report.instructions.hosts.length], [false, 1, 5]);
  assert.match(report.instructions.planHash, /^[0-9a-f]{64}$/);
  assert.ok(Array.isArray(JSON.parse(plain.stdout).checks) && JSON.parse(plain.stdout).instructions);
  assert.equal(report.checks.find((check) => check.name === "instructions").status, "fail");
  for (const { stdout, stderr } of [screen, json, preview, one]) {
    const text = (stdout + stderr).replaceAll("\\\\", "/").replaceAll("\\", "/").toLowerCase();
    assert.ok(!text.includes(SECRET), text);
    for (const dir of [home, fs.realpathSync.native(home)]) assert.ok(!text.includes(dir.replaceAll("\\", "/").toLowerCase()), text);
  }
  assert.equal(tryCli("doctor", "--instructions", "--discover").status, 2);
}));

test("apply-gate: 고른 ID 와 해시가 모두 있어야 하고, 계획 뒤 파일이 바뀌면 쓰지 않는다", () => sandbox((box) => {
  const { home, tryCli } = box, { file, id, hash } = planned(box);
  const misuse = [["--apply"], ["--apply", "--only", id], ["--apply", "--plan", hash], ["--plan", hash], ["--only"], ["--only", "R99"], ["--only", ","], ["--apply", "--dry-run", "--only", id, "--plan", hash], ["--restore"], ["--restore", "x", "--apply"], ["--all"]];
  let before = snapshot(home);
  for (const args of misuse) assert.equal(tryCli("instructions", ...args).status, 2, args.join(" "));
  const wrong = tryCli("instructions", "--apply", "--only", id, "--plan", "0".repeat(64));
  assert.deepEqual([wrong.status, /PLAN_STALE/.test(wrong.stderr)], [1, true]);
  assert.deepEqual(snapshot(home), before);
  fs.appendFileSync(file, "\n사용자가 더한 줄\n");
  before = snapshot(home);
  const late = tryCli("instructions", "--apply", "--only", id, "--plan", hash);
  assert.deepEqual([late.status, /PLAN_STALE/.test(late.stderr)], [1, true]);
  // 고칠 것이 사라져 ID 가 없어져도 같은 이유로 거절한다.
  write(file, "비움\n");
  assert.match(tryCli("instructions", "--apply", "--only", "R9", "--plan", hash).stderr, /PLAN_STALE/);
  write(file, Buffer.from(before[path.relative(home, file)][0], "base64").toString("utf8"));
  assert.deepEqual(Object.keys(snapshot(home)), Object.keys(before));
}));

test("손상된 마커가 있는 파일은 고르더라도 고치지 않는다", () => sandbox(({ at, home, env, tryCli }) => {
  write(at(".codex", "AGENTS.md"), `${RETIRED}<!-- END other -->\n`);
  const state = inspectInstructions({ home, env }), finding = state.findings.find((item) => item.rule === "orphan-plugin");
  assert.equal(finding.fix, "blocked");
  assert.throws(() => buildPlan(state, [finding.id]), { code: "BROKEN_MARKER" });
  assert.equal(buildPlan(state).hash, null);
  const refused = tryCli("instructions", "--only", finding.id);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /~.*unmatched-end:other@L4/);
}));

test("apply-backup-restore: 고른 조각만 지우고, 되돌리면 원본 바이트가 된다", () => sandbox((box) => {
  const { dot, tryCli } = box, { file, codex, id, hash } = planned(box);
  const applied = tryCli("instructions", "--apply", "--only", id, "--plan", hash);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(fs.readFileSync(file, "utf8"), codex.replace(RETIRED.replaceAll("\n", "\r\n"), ""));
  const key = /--restore (\S+)/.exec(applied.stdout)[1], dir = path.join(dot, "state", "instructions", key), journal = JSON.parse(fs.readFileSync(path.join(dir, "journal.json"), "utf8"));
  assert.deepEqual([journal.id, journal.planHash, journal.only, journal.files.length], [key, hash, [id], 1]);
  assert.equal(fs.readFileSync(path.join(dir, journal.files[0].backupFile), "utf8"), codex);
  const restored = tryCli("instructions", "--restore", key);
  assert.deepEqual([restored.status, restored.stdout.split(" ")[0]], [0, "restored"]);
  assert.equal(fs.readFileSync(file, "utf8"), codex);
  assert.match(tryCli("instructions", "--restore", key).stdout, /^unchanged/);
  for (const bad of ["../x", "none", "2000-01-01T00-00-00-000Z"]) assert.equal(tryCli("instructions", "--restore", bad).status, 1, bad);
}));

test("restore-user-edited: 적용 뒤 고친 파일은 그대로 두고 종료 코드 1 로 알린다", () => sandbox((box) => {
  const { home, env, dot, tryCli } = box, { file, plan, hash } = planned(box), { id } = applyPlan(plan, { expected: hash, dotHome: dot });
  fs.appendFileSync(file, "\n새 규칙\n");
  const edited = fs.readFileSync(file, "utf8"), result = tryCli("instructions", "--restore", id);
  assert.deepEqual([result.status, result.stdout.split(" ")[0]], [1, "preserved-modified"]);
  assert.equal(fs.readFileSync(file, "utf8"), edited);
  const backup = path.join(dot, "state", "instructions", id, "0-AGENTS.md");
  write(backup, "상한 백업");
  assert.throws(() => restorePlan(id, { dotHome: dot, home, env }), /백업이 기록과 달라/);
}));

test("쓴 결과가 계획과 다르면 원본으로 되돌리고 그때의 내용을 남기며, 쓰기 직전에 바뀐 파일은 덮지 않는다", () => sandbox((box) => {
  const { dot } = box, { file, codex, plan, hash } = planned(box), states = () => fs.readdirSync(path.join(dot, "state", "instructions")).sort();
  const damage = (target, text) => { fs.writeFileSync(target, `${text}덧붙은 글`); return true; };
  assert.throws(() => applyPlan(plan, { expected: hash, dotHome: dot, now: new Date(0), write: damage }), /원본으로 되돌렸습니다/);
  assert.equal(fs.readFileSync(file, "utf8"), codex);
  assert.match(fs.readFileSync(path.join(dot, "state", "instructions", states()[0], "0-undone-AGENTS.md"), "utf8"), /덧붙은 글$/);
  fs.writeFileSync(file, "그사이 바뀜");
  assert.throws(() => applyPlan(plan, { expected: hash, dotHome: dot }), { code: "PLAN_STALE" });
  assert.equal(fs.readFileSync(file, "utf8"), "그사이 바뀜");
}));

test("maskHome 은 구분자가 다른 표기도 바꾸고, 이름이 더 긴 이웃 폴더는 그대로 둔다", () => {
  const home = path.resolve("/people/ab");
  assert.equal(maskHome(`${home}${path.sep}x ${home.replaceAll("\\", "/")}/y ${home}cd`, home), `~${path.sep}x ~/y ${home}cd`);
});
