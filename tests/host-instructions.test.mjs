// 전역 지시 파일의 파서·진단·정리. 임시 홈에서만 돈다. 설치기의 손상 마커 시험은 dsmp1-master-prompt-install.test.mjs 에 있다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { BLOCKS, instructionSources, joinSegments, parseInstructionSegments, renderBlock, resolveReads } from "../scripts/lib/host-instructions.mjs";
import { inspectInstructions } from "../scripts/lib/instruction-findings.mjs";
import { applyPlan, buildPlan, restorePlan } from "../scripts/lib/instruction-plan.mjs";
import { columns, maskHome } from "../scripts/lib/instruction-report.mjs";
import os from "node:os";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";
import { globalInstructionFiles, installMasterPrompt, upsertCommonBlocks, upsertPrinciplesBlock } from "../scripts/lib/master-prompt-install.mjs";
import { disablePlugins } from "../scripts/lib/ownership.mjs";
import { ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

function unlinkCodex(link) {
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  fs.unlinkSync(link);
}

const SECRET = "본문비밀문구", CLI = path.join(ROOT, "scripts", "cli.mjs");
const installed = (host, user = "") => upsertCommonBlocks(upsertPrinciplesBlock(user), host);
const RETIRED = `## codemap 탐색 원칙\n- \`codemap query\` 를 먼저 쓴다 ${SECRET}\n\n`;
const MINE = `# 내 규칙\n- ${SECRET} 은 남는다\n\n`, TAIL = "# 끝\n마지막 줄에 줄바꿈 없음";

/** 폴더 안 모든 파일의 내용과 고친 시각. 빈 폴더가 생겨도 알 수 있게 폴더도 담는다. */
function snapshot(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(dir, file), [entry.isFile() ? fs.readFileSync(file).toString("base64") : "폴더", fs.statSync(file).mtimeMs]];
  }));
}
const rulesOf = (state, host) => state.findings.filter((finding) => finding.hosts.includes(host)).map((finding) => finding.rule);
/** 은퇴한 도구 절이 든 Codex 파일을 두고 그 절을 지우는 계획을 세운다. */
function planned({ at, home, env }, codex = `\uFEFF${installed("codex", MINE + RETIRED + TAIL).replaceAll("\n", "\r\n")}`) {
  const file = at(".codex", "AGENTS.md");
  write(file, codex);
  const state = inspectInstructions({ home, env }), id = state.findings.find((finding) => finding.rule === "orphan-plugin" && finding.edits).id, plan = buildPlan(state, [id]);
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
  const plan = buildPlan(state, state.findings.filter((finding) => finding.edits).map((finding) => finding.id)), [codex, agy] = ["AGENTS.md", "GEMINI.md"].map((name) => plan.files.find((item) => path.basename(item.file) === name).after);
  assert.equal(codex.split("# 반복").length, 2);
  assert.ok(!codex.includes("codemap query") && codex.includes("`codemap` 은 잊는다") && codex.includes("# 갈래 (둘)"));
  assert.ok(agy.includes(renderBlock("dotskills-noguess", BLOCKS[2].body("antigravity"), "\n")) && agy.includes("다른 모든 지시보다 우선한다"));
}));

test("doctor-readonly: 진단과 미리 보기는 파일을 쓰지 않고, 본문과 홈 경로 없이 한 화면에 든다", () => sandbox((box) => {
  const { at, home, tryCli } = box;
  write(at(".claude", "CLAUDE.md"), installed("claude", MINE)); write(at(".grok", "AGENTS.md"), installed("grok", MINE).replace("- 짐작으로 구현", "- 옛 글"));
  write(at(".gemini", "GEMINI.md"), `${SECRET}\n<!-- BEGIN dotskills-security -->\n`);
  const { id } = planned(box), before = snapshot(home);
  const screen = tryCli("doctor", "--instructions"), json = tryCli("doctor", "--instructions", "--json"), preview = tryCli("instructions"), one = tryCli("instructions", "--dry-run", "--only", id);
  assert.deepEqual(snapshot(home), before);
  const plain = tryCli("doctor", "--json");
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
  // 아무 호스트도 없는 빈 홈에서도 폴더 하나 만들지 않는다.
  const empty = path.join(box.base, "empty"), env = { ...box.env, HOME: empty, USERPROFILE: empty };
  fs.mkdirSync(empty);
  for (const args of [["doctor", "--instructions"], ["doctor", "--instructions", "--json"], ["instructions"]]) {
    const result = spawnSync(process.execPath, [CLI, ...args], { env, cwd: box.work, encoding: "utf8", windowsHide: true });
    assert.equal(result.stderr, "", args.join(" "));
    assert.deepEqual(fs.readdirSync(empty), [], args.join(" "));
  }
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

test("쓴 결과가 고른 것과 다르면 원본으로 되돌리고, 쓴 뒤나 쓰기 직전에 남이 고친 파일은 덮지 않는다", () => sandbox((box) => {
  const { dot } = box, { file, codex, plan, hash } = planned(box);
  // 계획은 그대로 썼지만 고르지 않은 조각이 사라진 경우다.
  const wrong = { ...plan, files: plan.files.map((item) => ({ ...item, selected: [] })) };
  assert.throws(() => applyPlan(wrong, { expected: hash, dotHome: dot, now: new Date(0) }), /원본으로 되돌렸습니다/);
  assert.equal(fs.readFileSync(file, "utf8"), codex);
  const racing = (target, text, isCurrent) => { assert.ok(isCurrent()); fs.writeFileSync(target, `${text}남이 더한 글`); return true; };
  assert.throws(() => applyPlan(plan, { expected: hash, dotHome: dot, now: new Date(1), write: racing }), { code: "PRESERVED_MODIFIED" });
  assert.match(fs.readFileSync(file, "utf8"), /남이 더한 글$/);
  fs.writeFileSync(file, "그사이 바뀜");
  assert.throws(() => applyPlan(plan, { expected: hash, dotHome: dot }), { code: "PLAN_STALE" });
  assert.equal(fs.readFileSync(file, "utf8"), "그사이 바뀜");
}));

test("maskHome 은 구분자가 다른 표기도 바꾸고, 이름이 더 긴 이웃 폴더는 그대로 둔다", () => {
  const home = path.resolve("/people/ab");
  assert.equal(maskHome(`${home}${path.sep}x ${home.replaceAll("\\", "/")}/y ${home}cd`, home), `~${path.sep}x ~/y ${home}cd`);
});

test("링크를 따라가 계정별 사본에 닿는 파일은 계획에 들지 않고, 되돌리기로도 쓰지 않는다", () => sandbox((box) => {
  const { at, home, dot } = box, account = at("account"), env = { ...box.env, CODEX_HOME: account };
  const { file, codex, plan, hash } = planned(box), { id } = applyPlan(plan, { expected: hash, dotHome: dot });
  fs.renameSync(at(".codex"), account);
  fs.symlinkSync(account, at(".codex"), "junction");
  const applied = fs.readFileSync(file, "utf8");
  assert.deepEqual(restorePlan(id, { dotHome: dot, home, env }).map((item) => item.status), ["preserved-unmanaged"]);
  assert.equal(fs.readFileSync(file, "utf8"), applied);
  write(file, codex);
  const state = inspectInstructions({ home, env }), finding = state.findings.find((item) => item.rule === "orphan-plugin");
  assert.equal(finding.fix, "manual");
  assert.equal(buildPlan(state).hash, null);
  // Orca 가 관리하는 폴더는 CODEX_HOME 으로 가리키지 않아도 막는다.
  const managed = at("AppData", "Roaming", "orca", "codex-accounts", "one", "home");
  unlinkCodex(at(".codex")); fs.mkdirSync(path.dirname(managed), { recursive: true }); fs.renameSync(account, managed);
  fs.symlinkSync(managed, at(".codex"), "junction");
  assert.ok(inspectInstructions({ home, env: box.env }).findings.every((item) => item.fix === "manual"));
}));

test("미리 본 뒤 링크가 다른 파일을 가리키면 내용이 같아도 쓰지 않는다", () => sandbox((box) => {
  const { at, dot } = box, { file, codex, plan, hash } = planned(box);
  fs.renameSync(at(".codex"), at("moved")); fs.symlinkSync(at("moved"), at(".codex"), "junction");
  assert.throws(() => applyPlan(plan, { expected: hash, dotHome: dot }), { code: "PLAN_STALE" });
  assert.equal(fs.readFileSync(file, "utf8"), codex);
}));

test("쓰이는 override 가 손상되면 알리되 고치지는 않고, 비어 있으면 세지 않는다", () => sandbox(({ at, home, env, tryCli }) => {
  write(at(".codex", "AGENTS.md"), "정상\n"); write(at(".codex", "AGENTS.override.md"), `${RETIRED}<!-- END other -->\n`);
  const state = inspectInstructions({ home, env }), broken = state.findings.find((finding) => finding.rule === "broken-marker");
  assert.deepEqual([broken?.file, broken?.hosts, broken?.status], [at(".codex", "AGENTS.override.md"), ["codex"], "fail"]);
  assert.equal(state.findings.find((finding) => finding.rule === "orphan-plugin").fix, "manual");
  assert.equal(tryCli("doctor", "--instructions").status, 1);
  write(at(".codex", "AGENTS.override.md"), "\n");
  assert.deepEqual(rulesOf(inspectInstructions({ home, env }), "codex"), []);
}));

test("본문에 적힌 worklog 작성자 이름을 화면과 JSON 에 내보내지 않는다", () => sandbox(({ at, tryCli }) => {
  write(at(".claude", "CLAUDE.md"), "node worklog.mjs append --agent private-name-one\nnode worklog.mjs append --agent private-name-two\n");
  const outputs = [["doctor", "--instructions"], ["doctor", "--json"], ["doctor"], ["instructions"]].map((args) => tryCli(...args).stdout).join("");
  assert.match(outputs, /conflict-agent/);
  assert.doesNotMatch(outputs, /private-name/);
}));

test("대화형 적용은 대상을 보이고 한 번 더 묻는다. y 가 아니면 쓰지 않는다", () => sandbox((box) => {
  const { env, work, home, base } = box, { file, codex, id, hash } = planned(box), tty = path.join(base, "tty.mjs");
  write(tty, "process.stdin.isTTY = true; process.stdout.isTTY = true;\n");
  const apply = (input, plan = hash) => spawnSync(process.execPath, ["--import", new URL(`file:///${tty.replaceAll("\\", "/").replace(/^\//, "")}`).href, CLI, "instructions", "--apply", "--only", id, "--plan", plan], { env, cwd: work, input, encoding: "utf8", windowsHide: true, timeout: 60000 });
  const before = snapshot(home);
  for (const input of ["n\n", "\n", ""]) {
    const result = apply(input);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /제거 +L[\s\S]*적용할까요\? \[y\/N\][\s\S]*취소했습니다/);
  }
  assert.doesNotMatch(apply("y\n", "0".repeat(64)).stdout, /적용할까요/);
  assert.deepEqual(snapshot(home), before);
  const accepted = apply("y\n");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.notEqual(fs.readFileSync(file, "utf8"), codex);
}));

/** 제거가 백업을 쓰는 순간에 끼어든다. */
function duringBackup(act, run) {
  const real = fs.writeFileSync;
  fs.writeFileSync = (file, data, ...rest) => {
    const isBackup = String(file).includes("uninstall-backup") && String(file).endsWith("CLAUDE.md");
    real(file, data, ...rest);
    if (isBackup) act(file, real);
  };
  syncBuiltinESMExports();
  try { return run(); } finally { fs.writeFileSync = real; syncBuiltinESMExports(); }
}

test("제거도 원본 바이트를 백업해 확인하고, 그사이 바뀐 파일과 UTF-8 이 아닌 파일은 덮지 않는다", () => sandbox(({ at, home, env, dot }) => {
  const file = at(".claude", "CLAUDE.md"), text = installed("claude", MINE), off = () => disablePlugins({ root: ROOT, home, env, plugins: new Set(["master-prompt"]) });
  write(file, text);
  assert.throws(() => duringBackup((backup, real) => real(backup, "상한 백업"), off), /백업을 다시 읽으니/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.throws(() => duringBackup((backup, real) => real(file, `${text}새 규칙\n`), off), /덮지 않고 멈췄습니다/);
  assert.equal(fs.readFileSync(file, "utf8"), `${text}새 규칙\n`);

  const legacy = Buffer.concat([Buffer.from(text), Buffer.from([0xb0, 0xa1, 0x0a])]);
  fs.writeFileSync(file, legacy);
  assert.match(off().problems.join(), /UTF-8 이 아니라/);
  assert.ok(fs.readFileSync(file).equals(legacy));

  fs.writeFileSync(file, text);
  const done = off();
  assert.deepEqual([done.problems, fs.readFileSync(file, "utf8")], [[], MINE]);
  assert.ok(done.backupDir.startsWith(dot) && fs.readdirSync(done.backupDir).some((name) => fs.readFileSync(path.join(done.backupDir, name), "utf8") === text));
}));

test("제거는 두 호스트가 함께 쓰는 파일을 한 번만 고치고, 계정별 사본에는 쓰지 않는다", () => sandbox(({ at, home, env }) => {
  const file = at(".codex", "AGENTS.md"), text = installed("codex", MINE), off = (extra) => disablePlugins({ root: ROOT, home, env: { ...env, ...extra }, plugins: new Set(["master-prompt"]) });
  write(file, text);
  const shared = off({ GROK_HOME: at(".codex") });
  assert.deepEqual([shared.problems, shared.edited.length, fs.readFileSync(file, "utf8")], [[], 1, MINE]);
  write(file, text);
  fs.renameSync(at(".codex"), at("account")); fs.symlinkSync(at("account"), at(".codex"), "junction");
  assert.match(off({ CODEX_HOME: at("account") }).problems.join(), /계정별 사본/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
}));

test("CLI 를 따로 실행하는 사이 링크가 내용이 같은 다른 파일을 가리키면 적용도 복원도 하지 않는다", () => sandbox((box) => {
  const { at, dot, home, tryCli } = box, { file, codex, id, hash } = planned(box);
  // 폴더가 아니라 링크를 지운다. rmdir 은 윈도우의 정션만 지운다.
  const point = (name) => { unlinkCodex(at(".codex")); fs.symlinkSync(at(name), at(".codex"), "junction"); };
  fs.renameSync(at(".codex"), at("one")); fs.cpSync(at("one"), at("two"), { recursive: true });
  fs.symlinkSync(at("two"), at(".codex"), "junction");
  const late = tryCli("instructions", "--apply", "--only", id, "--plan", hash);
  assert.deepEqual([late.status, /PLAN_STALE/.test(late.stderr)], [1, true], late.stdout);
  assert.equal(fs.readFileSync(file, "utf8"), codex);

  point("one");
  const plan = /--plan ([0-9a-f]{64})/.exec(tryCli("instructions", "--only", id).stdout)[1];
  const key = /--restore (\S+)/.exec(tryCli("instructions", "--apply", "--only", id, "--plan", plan).stdout)[1];
  const applied = fs.readFileSync(file, "utf8"), two = at("two", "AGENTS.md");
  assert.notEqual(applied, codex);
  // 지금 가리키는 파일이 적용 결과와 같아도, 원본과 같아도 다른 파일이다.
  for (const text of [applied, codex]) {
    write(two, text); point("two");
    const result = tryCli("instructions", "--restore", key);
    assert.deepEqual([result.status, result.stdout.split(" ")[0]], [1, "preserved-relinked"]);
    assert.deepEqual([fs.readFileSync(two, "utf8"), fs.readFileSync(at("one", "AGENTS.md"), "utf8")], [text, applied]);
  }
  // 실제 경로가 없는 기록도 믿지 않는다.
  point("one");
  const journalFile = path.join(dot, "state", "instructions", key, "journal.json"), saved = fs.readFileSync(journalFile, "utf8"), journal = JSON.parse(saved);
  delete journal.files[0].realPath; write(journalFile, journal);
  assert.deepEqual(restorePlan(key, { dotHome: dot, home, env: box.env }).map((item) => item.status), ["preserved-relinked"]);
  write(journalFile, saved);
  assert.equal(tryCli("instructions", "--restore", key).status, 0);
  assert.equal(fs.readFileSync(file, "utf8"), codex);
}));

test("기본 계획은 dotskills 블록만 담고, 사용자가 쓴 절은 --only 로 골라야 들어간다", () => sandbox(({ at, home, env, tryCli }) => {
  const file = at(".codex", "AGENTS.md"), user = `${RETIRED}# 반복\n같음\n\n# 반복\n같음\n`;
  write(file, user);
  const state = inspectInstructions({ home, env }), ids = state.findings.filter((finding) => finding.edits).map((finding) => finding.id);
  assert.deepEqual(buildPlan(state), { only: [], files: [], hash: null });
  assert.deepEqual(state.findings.filter((finding) => finding.edits).map((finding) => [finding.rule, finding.fix]), [["orphan-plugin", "select"], ["dup-topic", "select"]]);
  const preview = tryCli("instructions");
  assert.equal(preview.status, 0);
  assert.ok(preview.stdout.includes(ids.join(", ")) && !preview.stdout.includes("--plan"), preview.stdout);
  assert.equal(buildPlan(state, ids).files[0].after, "# 반복\n같음\n\n");

  write(file, installed("codex", user).replace("- 짐작으로 구현", "- 옛 글"));
  const mixed = buildPlan(inspectInstructions({ home, env }));
  assert.deepEqual([mixed.only.length, mixed.files[0].after], [1, installed("codex", user)]);
}));

function hostSandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ds-host-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const at = p => path.join(home, p);
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), HOME: home, USERPROFILE: home,
    DOTSKILLS_CODEX_BIN: at("none"), DOTSKILLS_PROTECT_SCAN_ROOTS: home };
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args],
    { env, cwd: home, encoding: "utf8", windowsHide: true });
  const run = (...args) => {
    const r = cli(...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  };
  const files = Object.fromEntries(globalInstructionFiles({ home, env }));
  const install = (...hosts) => installMasterPrompt({ root: ROOT, home, env, hosts });
  const write = (file, text = "") => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  return { home, env, at, cli, run, files, install, write };
}
const read = file => fs.readFileSync(file, "utf8");

test("V2-01 OpenCode loads all four server functions and uninstall restores user config", async t => {
  const { at, run, write } = hostSandbox(t);
  const file = at(".config/opencode/opencode.json");
  write(file, '{"plugin":["existing"]}');
  run("install", "--host", "opencode");
  const cfg = JSON.parse(read(file));
  assert.equal("plugins" in cfg, false);
  assert.equal(cfg.plugin.length, 5);
  for (const url of cfg.plugin.slice(1)) {
    const { default: plugin } = await import(url.endsWith(".js") ? url : url + "/index.js");
    assert.equal(typeof plugin, "function");
    const hooks = await plugin({ directory: path.dirname(file) });
    assert.equal(typeof hooks["tool.execute.after"], "function");
  }
  run("uninstall");
  assert.deepEqual(JSON.parse(read(file)), { plugin: ["existing"] });
});

test("V2-02 shared instruction symlinks survive install and repeated uninstall", t => {
  const { at, run, files, write } = hostSandbox(t);
  const target = at("dotfiles/rules.md"), user = "\uFEFF# User\r\nkeep me\r\n";
  write(target, user);
  for (const file of [files.claude, files.codex]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.symlinkSync(target, file, "file"); }
    catch (error) {
      if (error.code === "EPERM" && process.platform === "win32") return t.skip("File symlink privilege required");
      throw error;
    }
  }
  run("install", "--host", "claude,codex", "--with", "master-prompt");
  assert.equal(read(target).match(/<!-- BEGIN dotskills-/g)?.length, 4);
  run("uninstall");
  run("uninstall");
  assert.equal(read(target), user);
  for (const file of [files.claude, files.codex]) assert.ok(fs.lstatSync(file).isSymbolicLink());
});

for (const host of ["codex", "antigravity", "opencode", "grok"]) test("V2-03 worklog runs on " + host, t => {
  const { home, env, files, install } = hostSandbox(t);
  assert.ok(install(host).ok);
  const text = read(files[host]);
  assert.doesNotMatch(text, /~\/\.claude\/skills\/project-journal/);
  const script = /node (~\/\S+worklog\.mjs) recent/.exec(text)[1].replace("~", home);
  const result = spawnSync(process.execPath, [script, "recent", "--days", "3"], { cwd: home, env, windowsHide: true });
  assert.equal(result.status, 0, String(result.stderr));
});

test("V2-04 Grok inherits Claude once and preserves manual instructions on upgrade", t => {
  const { home, env, files, install, write } = hostSandbox(t);
  write(files.grok, "manual\n");
  assert.ok(install("grok").ok);
  assert.ok(install("claude", "grok").ok);
  assert.ok(read(files.grok).endsWith("manual\n"));
  assert.match(read(files.grok), /--agent grok /);
  const rules = rulesOf(inspectInstructions({ home, env }), "grok");
  assert.ok(!rules.includes("dup-effective") && !rules.includes("conflict-agent"));
  assert.ok(!install("claude", "grok").tier1.some(item => item.written));
  assert.ok(!install("grok").tier1.some(item => item.written));
  assert.equal(read(files.claude).match(/<!-- BEGIN dotskills-/g).length, 4);
  disablePlugins({ root: ROOT, home, env, plugins: new Set(["master-prompt"]) });
  assert.equal(read(files.grok), "manual\n");
});

test("V2-05 CLI rejects damaged instructions before creating any files", t => {
  const { files, home, cli, write } = hostSandbox(t);
  write(files.codex, "<!-- BEGIN dotskills-security -->\n");
  const list = () => fs.readdirSync(home, { recursive: true });
  if (process.platform === "win32") fs.mkdirSync(path.join(home, "AppData", "Roaming"), { recursive: true });
  const before = list();
  assert.equal(cli("install", "--host", "claude,codex", "--with", "master-prompt").status, 1);
  assert.deepEqual(list(), before);
});

test("V2-05 remove only generated empty configs across reinstall", t => {
  const { run, at, write } = hostSandbox(t);
  const paths = [".codex/hooks.json", ".gemini/config/hooks.json", ".config/opencode/opencode.json"].map(at);
  for (const file of paths) fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const existing of [false, true]) {
    if (existing) for (const file of paths) write(file, "{}");
    for (let i = 0; i < 2; i++) run("install", "--host", "codex,antigravity,opencode");
    assert.ok(paths.slice(0, 2).every(fs.existsSync));
    const hasOpenCode = fs.existsSync(paths[2]);
    run("uninstall");
    assert.deepEqual(paths.map(file => fs.existsSync(file)), paths.map(() => existing));
    assert.ok(hasOpenCode);
  }
});

test("host directory links survive pruning and repeated uninstall", t => {
  const { at, run, write, files } = hostSandbox(t);
  write(at("dot/AGENTS.md"), "user\n");
  fs.symlinkSync(at("dot"), at(".codex"), process.platform === "win32" ? "junction" : "dir");
  run("install", "--host", "codex", "--with", "master-prompt");
  assert.match(read(files.codex), /BEGIN dotskills-/);
  run("uninstall");
  run("uninstall");
  assert.ok(fs.lstatSync(at(".codex")).isSymbolicLink());
  assert.equal(read(files.codex), "user\n");
});

test("invalid OpenCode config leaves all hosts untouched", t => {
  const { home, at, write, cli } = hostSandbox(t);
  if (process.platform === "win32") fs.mkdirSync(at("AppData/Roaming"), { recursive: true });
  for (const body of ["{bad", '{"plugins":"oops"}', '{"plugin":false}']) {
    const file = at(".config/opencode/opencode.json");
    write(file, body);
    const entries = () => fs.readdirSync(home, { recursive: true });
    const before = entries();
    assert.equal(cli("install", "--host", "claude,codex,opencode").status, 1);
    assert.deepEqual(entries(), before);
    assert.equal(read(file), body);
  }
});

test("external instruction links allow purge unless managed blocks remain", { skip: process.platform === "win32" }, t => {
  const { at, files, cli, run, write } = hostSandbox(t);
  const outside = hostSandbox(t).at("rules");
  write(outside, "manual");
  fs.mkdirSync(at(".claude"));
  fs.symlinkSync(outside, files.claude);
  run("install", "--host", "codex");
  write(at(".dotskills/data"), "data");
  run("uninstall", "--purge-data");
  assert.ok(!fs.existsSync(at(".dotskills/data")));
  run("install", "--host", "codex");
  write(outside, installed("claude", "manual"));
  const result = cli("uninstall");
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /블록이 남아/);
  assert.match(read(outside), /BEGIN dotskills-/);
});

test("custom Grok home supplies the actual journal command", t => {
  const { at, env, run } = hostSandbox(t);
  env.GROK_HOME = at("custom-grok");
  run("install", "--host", "grok", "--with", "master-prompt,project-journal");
  assert.match(read(at("custom-grok/AGENTS.md")), /custom-grok\/skills\/project-journal\/scripts\/worklog.mjs/);
  assert.ok(fs.existsSync(at("custom-grok/skills/project-journal/scripts/worklog.mjs")));
});

test("disabled journal installs neither commands nor skills", t => {
  for (const config of [false, true]) {
    const { at, files, run, write } = hostSandbox(t);
    if (config) write(at(".dotskills/config.json"), '{"version":1,"enabledPlugins":{"project-journal":false}}');
    run("install", "--host", "claude,codex,grok", "--with", "master-prompt", ...(config ? [] : ["--without", "project-journal"]));
    assert.doesNotMatch(read(files.grok), /worklog\.|--agent grok/);
    assert.doesNotMatch(read(files.codex), /worklog.mjs/);
    assert.ok(!fs.existsSync(at(".codex/skills/project-journal")));
    run("uninstall");
    assert.equal(fs.existsSync(files.grok), false);
  }
});

test("Claude reconciles managed Grok and doctor detects lost inheritance", t => {
  const { home, env, files, install } = hostSandbox(t);
  assert.ok(install("grok").ok && install("claude").ok);
  assert.doesNotMatch(read(files.grok), /BEGIN dotskills-master/);
  fs.unlinkSync(files.claude);
  assert.ok(rulesOf(inspectInstructions({ home, env }), "grok").includes("missing-inheritance"));
  assert.ok(install("grok").ok);
  assert.match(read(files.grok), /BEGIN dotskills-master/);
});

test("read-only instruction parent rejects every host before writes", { skip: process.platform === "win32" || process.getuid() === 0 }, t => {
  const { home, at, cli } = hostSandbox(t);
  fs.mkdirSync(at(".gemini/config"), { recursive: true });
  fs.chmodSync(at(".gemini"), 0o555);
  try {
    const entries = () => fs.readdirSync(home, { recursive: true });
    const before = entries();
    assert.equal(cli("install", "--host", "claude,antigravity", "--with", "master-prompt").status, 1);
    assert.deepEqual(entries(), before);
  } finally { fs.chmodSync(at(".gemini"), 0o755); }
});

test("OpenCode schema alone does not retain a generated config", t => {
  const { at, run, write } = hostSandbox(t);
  const file = at(".config/opencode/opencode.json");
  run("install", "--host", "opencode");
  write(file, JSON.stringify({ ...JSON.parse(read(file)), $schema: "https://opencode.ai/config.json" }));
  run("uninstall");
  assert.ok(!fs.existsSync(file));
});

test("linked host configs lose only managed registrations on uninstall", t => {
  const { at, run, write } = hostSandbox(t);
  const paths = [".claude/settings.json", ".codex/hooks.json", ".gemini/config/hooks.json", ".config/opencode/opencode.json"];
  const configs = paths.map(at);
  for (const [index, file] of configs.entries()) {
    const target = at("dotfiles/" + index + ".json");
    write(target, '{"user":true}');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.symlinkSync(target, file, "file"); }
    catch (error) {
      if (process.platform === "win32" && error.code === "EPERM") return t.skip("File symlink privilege required");
      throw error;
    }
  }
  run("install", "--host", "claude,codex,antigravity,opencode");
  for (const file of configs) assert.match(read(file), /dotskills/i);
  run("uninstall");
  run("uninstall");
  for (const [index, file] of configs.entries()) {
    assert.ok(fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.readlinkSync(file), at("dotfiles/" + index + ".json"));
    const expected = index < 2 ? { user: true, hooks: {} } : { user: true };
    assert.deepEqual(JSON.parse(read(file)), expected);
  }
  const key = "maintenance@dotskills";
  write(configs[0], JSON.stringify({ enabledPlugins: { [key]: true } }));
  run("disable", "maintenance");
  assert.equal(JSON.parse(read(configs[0])).enabledPlugins[key], false);
  run("enable", "maintenance");
  assert.equal(JSON.parse(read(configs[0])).enabledPlugins[key], true);
  assert.ok(fs.lstatSync(configs[0]).isSymbolicLink());
});

test("uninstall restores OpenCode fallback and preserves existing or edited instructions", t => {
  const { home, env, files, run, write } = hostSandbox(t);
  write(files.claude, "fallback\n");
  write(files.codex, "");
  for (let i = 0; i < 2; i++) run("install", "--host", "codex,antigravity,opencode,grok", "--with", "master-prompt");
  assert.match(read(files.opencode), /BEGIN dotskills-/);
  fs.appendFileSync(files.antigravity, "manual\n");
  run("uninstall");
  assert.equal(fs.existsSync(files.opencode), false);
  assert.equal(fs.existsSync(files.grok), false);
  assert.equal(read(files.claude), "fallback\n");
  assert.equal(read(files.codex), "");
  assert.equal(read(files.antigravity), "manual\n");
  assert.deepEqual(inspectInstructions({ home, env }).reads.find(item => item.host === "opencode").effectiveFiles, [files.claude]);
});
