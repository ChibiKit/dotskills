import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkBlindAuditGates } from "../scripts/gates.mjs";
import { openStore } from "../../decision-memory/lib/store.mjs";
import { projectId } from "../../decision-memory/lib/project.mjs";
import { cmdOverride, cmdPruneWorktrees, cmdRecordRound, cmdRegister, cmdReviewHandoff, cmdVerify, extractRoundNumber, resolveCodexExecutable } from "../scripts/blind-audit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(PLUGIN_ROOT, "..", "..");
const HOOK = path.join(PLUGIN_ROOT, "hooks-handlers", "on-pre-dispatch.mjs");
const PJ_SESSION_START = path.join(REPO_ROOT, "plugins", "project-journal", "hooks-handlers", "on-session-start.mjs");
const PJ_COMPACT = path.join(REPO_ROOT, "plugins", "project-journal", "hooks-handlers", "on-compact.mjs");

// 이 PC 의 실제 결정 기록을 읽지 않도록 시험 전용 저장소를 쓴다.
const DM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ba-dm-"));
process.env.DOTSKILLS_HOME = DM_HOME;
delete process.env.DM_DB;
delete process.env.DM_CLI;
test.after(() => fs.rmSync(DM_HOME, { recursive: true, force: true }));

/** 시험용 결정 기록을 하나 만들고 번호를 돌려준다. */
function addRecord(project, kind = "decision") {
  const store = openStore(path.join(DM_HOME, "decision-memory", `${project}.db`));
  try { return store.add(kind, { text: "시험용 기록" }).id; } finally { store.close(); }
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function initTempRepo(profile = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ba-test-"));
  git(["init"], tmp);
  git(["config", "user.email", "test@example.com"], tmp);
  git(["config", "user.name", "Test"], tmp);
  fs.writeFileSync(path.join(tmp, "README.md"), "# Test\n", "utf8");
  git(["add", "README.md"], tmp);
  git(["commit", "-m", "init"], tmp);
  if (profile) {
    fs.mkdirSync(path.join(tmp, ".dotskills"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".dotskills", "audit-profile.json"), JSON.stringify(profile, null, 2), "utf8");
  }
  return tmp;
}

const DEFAULT_PROFILE = {
  active: true,
  blindWorktreePattern: "secreview*",
  requiredSuites: [{ name: "smoke", cmd: "node -e \"process.exit(0)\"" }],
  freezeMode: "critical-high-only",
  forbiddenNewPatterns: [{ name: "hard-cap", pattern: "FORBIDDEN_CAP_999", message: "임의 상한 금지" }],
  requiredSpecSections: ["확정 불변 원칙", "미활성/범위 외 기능"],
  convergence: { maxStagnantRounds: 2, maxRepeatFileRounds: 2 },
  handoffReview: {
    enabled: true,
    effort: "high",
    policyDocs: ["docs/INVARIANTS.md"],
    inactiveFeatures: ["ghost-experimental-flag"],
  },
};

test("옵트인 격리: audit-profile.json 미존재 또는 active:false 저장소는 즉시 통과한다", () => {
  const noProfile = initTempRepo(null);
  const inactive = initTempRepo({ ...DEFAULT_PROFILE, active: false });
  try {
    for (const dir of [noProfile, inactive]) {
      assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: dir, tool_input: { command: "git push" } }).deny, false);
      assert.equal(checkBlindAuditGates({
        tool_name: "Bash", cwd: dir,
        tool_input: { command: "orca orchestration send --to bot:x --body \"[중간] 수정\"" },
      }).deny, false);
    }
  } finally {
    fs.rmSync(noProfile, { recursive: true, force: true });
    fs.rmSync(inactive, { recursive: true, force: true });
  }
});

test("백지 워커 자동 격리: 게이트 통과 + project-journal 저널·결정 미주입", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    fs.writeFileSync(path.join(tmp, "JOURNAL.md"), "# JOURNAL\n\n## 검증 완료\n- 비밀 과거 이력\n", "utf8");
    fs.writeFileSync(path.join(tmp, "CHECKLIST.md"), "# CHECKLIST\n- [ ] 비밀 체크리스트\n", "utf8");

    // 1) 일반 세션에서는 project-journal 이 저널을 주입한다
    const normalPj = spawnSync(process.execPath, [PJ_SESSION_START], {
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: tmp }),
      env: { ...process.env, BLIND_AUDIT_WORKER: "" },
      encoding: "utf8",
    });
    assert.equal(normalPj.status, 0);
    assert.match(normalPj.stdout, /JOURNAL\.md|비밀 과거 이력|CHECKLIST/);

    // 2) .blind-audit-worker 마커가 있으면 게이트 통과 + 저널/체크리스트/결정 미주입
    fs.writeFileSync(path.join(tmp, ".blind-audit-worker"), "round=34\n", "utf8");
    assert.equal(checkBlindAuditGates({
      tool_name: "Bash", cwd: tmp,
      tool_input: { command: "git push" },
    }).deny, false);

    const blindPj = spawnSync(process.execPath, [PJ_SESSION_START], {
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: tmp }),
      env: { ...process.env, BLIND_AUDIT_WORKER: "" },
      encoding: "utf8",
    });
    assert.equal(blindPj.status, 0);
    assert.doesNotMatch(blindPj.stdout, /비밀 과거 이력|비밀 체크리스트/);

    const blindCompact = spawnSync(process.execPath, [PJ_COMPACT], {
      input: JSON.stringify({ hook_event_name: "PostCompact", cwd: tmp }),
      env: { ...process.env, BLIND_AUDIT_WORKER: "" },
      encoding: "utf8",
    });
    assert.equal(blindCompact.status, 0);
    assert.doesNotMatch(blindCompact.stdout, /비밀 과거 이력|비밀 체크리스트/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("1. contract-regression-gate: 스탬프 없으면 차단, verify 후 통과, --dm 오버라이드 통과", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    const blocked = checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git push" } });
    assert.equal(blocked.deny, true);
    assert.match(blocked.reason, /contract-regression-gate/);

    cmdVerify(tmp);
    const passed = checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git push" } });
    assert.equal(passed.deny, false);

    // 새 커밋 후 스탬프가 구버전이 되면 다시 차단, override 로 통과
    fs.writeFileSync(path.join(tmp, "a.txt"), "hi\n", "utf8");
    git(["add", "a.txt"], tmp);
    git(["commit", "-m", "second"], tmp);
    assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git push" } }).deny, true);

    cmdOverride(tmp, { gate: "contract-regression-gate", dm: `dm-${addRecord(projectId(tmp))}`, reason: "테스트" });
    assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git push" } }).deny, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("2. audit-convergence-gate: 2회 연속 미감소 또는 동일 파일 재발 시 차단, 개선 시 통과, --dm 오버라이드 통과", () => {
  // 라운드 상한은 다음 시험이 본다. 여기서는 정체·재발 판정만 보려고 넉넉히 둔다.
  const tmp = initTempRepo({ ...DEFAULT_PROFILE, convergence: { ...DEFAULT_PROFILE.convergence, maxRounds: 9 } });
  try {
    cmdVerify(tmp);
    const spec = path.join(tmp, "spec.md");
    fs.writeFileSync(spec, "## 확정 불변 원칙\n- 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
    const cmd = `orca orchestration worker-start --security-audit --task sec35 --spec-file "${spec}"`;

    // 개선 추세 + 다른 파일 → 통과
    cmdRecordRound(tmp, { round: 1, critical: 3, high: 2, files: ["a.js"] });
    cmdRecordRound(tmp, { round: 2, critical: 1, high: 1, files: ["b.js"] });
    assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } }).deny, false);

    // 동일 파일 재발(b.js 2회 연속) → 차단
    cmdRecordRound(tmp, { round: 3, critical: 1, high: 0, files: ["b.js"] });
    const repDeny = checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } });
    assert.equal(repDeny.deny, true);
    assert.match(repDeny.reason, /audit-convergence-gate/);

    // --dm 오버라이드 통과
    cmdOverride(tmp, { gate: "audit-convergence-gate", dm: `dm-${addRecord(projectId(tmp))}`, reason: "구조 결정 완료" });
    assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } }).deny, false);

    // 동일 회차(34차) 병렬 형제 워크트리(secreview34-astra)가 있을 때 --task-title / --spec-file 만 있는 34차 neon 은 오탐하지 않는다
    const wtSibling = path.join(path.dirname(tmp), `secreview34-astra-${path.basename(tmp)}`);
    try {
      git(["worktree", "add", "-b", "secreview34-astra-b", wtSibling], tmp);
      const spec34 = path.join(tmp, "secreview34-spec-neon.md");
      fs.writeFileSync(spec34, "## 확정 불변 원칙\n- 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
      const siblingCmd = `orca orchestration worker-start --security-audit --task-title "task:secreview34-neon" --spec-file "${spec34}"`;
      assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: siblingCmd } }).deny, false);
    } finally {
      if (fs.existsSync(wtSibling)) fs.rmSync(wtSibling, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("2-1. audit-convergence-gate 라운드 상한: 기본 2회, 수렴하면 다시 세고, 설정·--dm 으로만 넘는다", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    cmdVerify(tmp);
    const spec = path.join(tmp, "spec.md");
    fs.writeFileSync(spec, "## 확정 불변 원칙\n- 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
    const check = () => checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: `orca orchestration worker-start --security-audit --task sec35 --spec-file "${spec}"` } });

    // 1라운드에 치명·높음이 남으면 2라운드는 허용한다
    cmdRecordRound(tmp, { round: 1, critical: 3, high: 2, files: ["a.js"] });
    assert.equal(check().deny, false);
    // 줄었고 파일도 다르지만 2라운드 뒤에도 남았으면 3라운드는 막는다
    cmdRecordRound(tmp, { round: 2, critical: 0, high: 1, files: ["b.js"] });
    const capped = check();
    assert.equal(capped.deny, true);
    assert.match(capped.reason, /audit-convergence-gate\] 라운드 상한.*상한 2/);

    // 2라운드에서 치명·높음이 0 이면(비차단만 남음) 막지 않고, 이후 횟수는 처음부터 센다
    cmdRecordRound(tmp, { round: 2, critical: 0, high: 0, files: [] });
    assert.equal(check().deny, false);
    cmdRecordRound(tmp, { round: 3, critical: 0, high: 2, files: ["c.js"] });
    assert.equal(check().deny, false);
    cmdRecordRound(tmp, { round: 4, critical: 0, high: 1, files: ["d.js"] });
    assert.equal(check().deny, true);

    // 프로파일로 상한을 바꿀 수 있고, 사용자 결정으로 넘을 수 있다
    const profileFile = path.join(tmp, ".dotskills", "audit-profile.json");
    fs.writeFileSync(profileFile, JSON.stringify({ ...DEFAULT_PROFILE, convergence: { ...DEFAULT_PROFILE.convergence, maxRounds: 3 } }), "utf8");
    assert.equal(check().deny, false);
    fs.writeFileSync(profileFile, JSON.stringify(DEFAULT_PROFILE), "utf8");
    assert.equal(check().deny, true);
    cmdOverride(tmp, { gate: "audit-convergence-gate", dm: `dm-${addRecord(projectId(tmp))}`, reason: "구조 결정 완료" });
    assert.equal(check().deny, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("2-2. 라운드 상한: 검수라는 말이 스펙 파일 본문에만 있어도 적용한다", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    const start = args => checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: `orca orchestration worker-start ${args}` } });
    const write = (name, text) => { fs.writeFileSync(path.join(tmp, name), text, "utf8"); return name; };
    const audits = ["보안검수를 진행한다.", "백지 검수 3차", "백지 교차검수 R3", "보안·품질 교차 검수", "Run a security audit.", "Do a blind cross-review."]
      .map((text, i) => write(`audit${i}.md`, `# 작업\n${text}\n`));
    const plain = write("plain.md", "# 작업\n버튼 색을 바꾼다.\n");
    const filler = "가".repeat(1024 * 1024);
    const hugeAudit = write("huge-audit.md", `${filler}\n보안검수\n`);
    const hugeFix = write("huge-fix.md", `${filler}\n버튼 색을 바꾼다.\n`);
    const all = [...audits, plain, hugeAudit, hugeFix, "missing.md", "-"];

    // 상한에 닿기 전에는 어떤 스펙도 새로 막지 않는다
    cmdRecordRound(tmp, { round: 1, critical: 1, high: 0, files: ["a.js"] });
    for (const f of all) assert.equal(start(`--task fix9 --spec-file ${f}`).deny, false, f);

    cmdRecordRound(tmp, { round: 2, critical: 0, high: 1, files: ["b.js"] });
    for (const f of audits) {
      const r = start(`--task fix9 --spec-file ${f}`);
      assert.equal(r.deny, true, f);
      assert.match(r.reason, /라운드 상한/);
    }
    assert.equal(start(`--task fix9 --spec-file="${path.join(tmp, audits[0])}"`).deny, true, "절대 경로");
    assert.equal(start(`--task fix9 --spec-file ${plain} --spec-file ${audits[0]}`).deny, true, "여러 번 준 스펙");
    assert.equal(start('--task fix9 --spec "백지 교차검수 R3"').deny, true, "명령줄 본문");
    // 크기는 판정에 영향을 주지 않는다
    assert.equal(start(`--task fix9 --spec-file ${hugeAudit}`).deny, true);
    assert.equal(start(`--task fix9 --spec-file ${hugeFix}`).deny, false);
    // 읽을 수 없는 스펙(없는 파일·표준입력)은 검수가 아니라고 볼 수 없다
    assert.match(start("--task fix9 --spec-file=-").reason ?? "", /확인하지 못한 스펙/);
    for (const f of ["missing.md", "-", '"-"', `${plain} --spec-file -`]) assert.match(start(`--task fix9 --spec-file ${f}`).reason ?? "", /확인하지 못한 스펙/, f);
    // 검수와 무관한 작업은 상한 뒤에도 배정된다
    assert.equal(start(`--task fix9 --spec-file ${plain}`).deny, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("2-3. 본문에 검수라는 말이 있어도 높음 이상 단독 수정 게이트를 그대로 거친다", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    fs.writeFileSync(path.join(tmp, "fix.md"), "보안검수에서 나온 결함을 고친다.\n\n- [높음] 원인 A\n- [높음] 원인 B\n", "utf8");
    const r = checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "orca orchestration worker-start --task fix9 --worktree new-child --spec-file fix.md" } });
    assert.equal(r.deny, true);
    assert.match(r.reason, /single-high-issue-gate/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("override 는 실제로 있는 결정·정정 번호만 받는다", async () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    const push = () => checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git push" } }).deny;
    const override = dm => cmdOverride(tmp, { gate: "contract-regression-gate", dm, reason: "시험" });
    const file = path.join(tmp, ".dotskills", "audit-overrides.json");
    const byHand = dm => fs.writeFileSync(file, JSON.stringify({ overrides: [{ gate: "contract-regression-gate", dm, commit: git(["rev-parse", "HEAD"], tmp) }] }), "utf8");

    // 저장소가 없거나, 번호가 없거나, 번호 꼴이 아니면 받지 않고 파일도 남기지 않는다
    assert.throws(() => override("1"), /결정/);
    const project = projectId(tmp), own = addRecord(project);
    for (const bad of ["999999", "dm-999999", "e1", "item1-release", "승인", "0", "-1", `${own}x`, `decision:${own} 외`, `correction:${own}`]) {
      assert.throws(() => override(bad), /결정/, bad);
    }
    assert.equal(fs.existsSync(file), false);
    // 파일을 손으로 써도 통과하지 못한다
    for (const bad of ["dm-999999", "승인", true, { id: own }]) { byHand(bad); assert.equal(push(), true, JSON.stringify(bad)); }
    fs.rmSync(file);

    // 저장소 DB 의 결정·정정과 공용(default) DB 의 결정은 받는다
    const correction = addRecord(project, "correction");
    addRecord("default"); addRecord("default"); const shared = addRecord("default");
    for (const ok of [String(own), `#${own}`, `dm-${own}`, `dm #${own}`, `decision:${own}`, `correction:${correction}`, `dm-${shared}`]) {
      override(ok);
      assert.equal(push(), false, ok);
      fs.rmSync(file);
    }
    // 새 결정으로 대체된 옛 결정은 더는 승인이 아니다
    override(String(own));
    const store = openStore(path.join(DM_HOME, "decision-memory", `${project}.db`));
    const newer = store.add("decision", { text: "바뀐 결정", replaces: { kind: "decision", id: own } }).id;
    store.close();
    assert.equal(push(), true);
    fs.rmSync(file);
    // 검증·실패 기록 번호는 승인이 아니다
    for (let i = 0; i < 5; i++) addRecord(project, "failure");
    assert.throws(() => override("5"), /결정/);

    // 결정 기억을 읽지 못하면 막는다
    override(String(newer));
    process.env.DM_CLI = path.join(tmp, "no-such-dm.mjs");
    assert.equal(push(), true);
    assert.throws(() => override(String(newer)), /결정/);
    delete process.env.DM_CLI;
    assert.equal(push(), false);

    // REVISE 차단기의 --owner-override 도 같은 확인을 거친다
    fs.writeFileSync(path.join(tmp, "h.md"), "- [높음] 원인 A\n", "utf8");
    const review = ownerOverride => cmdReviewHandoff(tmp, { file: path.join(tmp, "h.md"), ownerOverride, reason: "재설계", env: { ...process.env, JEV_MODEL_CACHE_FILE: cacheFile }, runner: () => JSON.stringify({ verdict: "APPROVE", summary: "승인", blockers: [], warnings: [] }) });
    const cacheFile = path.join(tmp, "models.json");
    fs.writeFileSync(cacheFile, JSON.stringify({ openai: { astra: "gpt-6.3-astra" } }), "utf8");
    await assert.rejects(review("dm-999999"), /결정/);
    await review(`dm-${newer}`);
  } finally {
    delete process.env.DM_CLI;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("3. scope-freeze-gate: [중간]/[낮음] 지시서 및 forbiddenNewPatterns 커밋 차단, 정상 통과 및 --dm 오버라이드", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  const env = { ...process.env, BLIND_AUDIT_REGISTRY: path.join(tmp, "audit-registry.json") };
  try {
    const badSend = checkBlindAuditGates({
      tool_name: "Bash", cwd: tmp,
      tool_input: { command: "orca orchestration send --to bot:dev --body \"[중간] 리팩토링\"" },
    }, { env });
    assert.equal(badSend.deny, true);
    assert.match(badSend.reason, /scope-freeze-gate/);

    const okSend = checkBlindAuditGates({
      tool_name: "Bash", cwd: tmp,
      tool_input: { command: "orca orchestration send --to bot:dev --body \"[치명] 인증 우회 수정\"" },
    }, { env });
    assert.equal(okSend.deny, false);

    fs.writeFileSync(path.join(tmp, "cap.js"), "const x = FORBIDDEN_CAP_999;\n", "utf8");
    git(["add", "cap.js"], tmp);
    const badCommit = checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git commit -m test" } }, { env });
    assert.equal(badCommit.deny, true);
    assert.match(badCommit.reason, /scope-freeze-gate/);

    cmdOverride(tmp, { gate: "scope-freeze-gate", dm: `dm-${addRecord(projectId(tmp))}`, reason: "예외 승인" });
    assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: "git commit -m test" } }, { env }).deny, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("4. worktree-hygiene-gate: 이전 검수 워크트리 잔존 시 차단, prune-worktrees 후 통과", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  const wtDir = path.join(path.dirname(tmp), `secreview33-${path.basename(tmp)}`);
  try {
    cmdVerify(tmp);
    const spec = path.join(tmp, "spec.md");
    fs.writeFileSync(spec, "## 확정 불변 원칙\n- 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
    git(["worktree", "add", "-b", "secreview33-b", wtDir], tmp);
    fs.writeFileSync(path.join(wtDir, "report.md"), "# 33차 보고서\n", "utf8");

    const cmd = `orca orchestration worker-start --security-audit --round 34 --task sec34 --spec-file "${spec}"`;
    const blocked = checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } });
    assert.equal(blocked.deny, true);
    assert.match(blocked.reason, /worktree-hygiene-gate/);

    const pruneRes = cmdPruneWorktrees(tmp, { before: 34 });
    assert.equal(pruneRes.removed.length, 1);
    assert.equal(pruneRes.archived.length, 1);
    assert.ok(fs.existsSync(pruneRes.archived[0]));

    assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } }).deny, false);

    // 동일 회차(34차) 병렬 형제 워크트리(secreview34-astra)가 있을 때 --task-title / --spec-file 만 있는 34차 neon 은 오탐하지 않는다
    const wtSibling = path.join(path.dirname(tmp), `secreview34-astra-${path.basename(tmp)}`);
    try {
      git(["worktree", "add", "-b", "secreview34-astra-b", wtSibling], tmp);
      const spec34 = path.join(tmp, "secreview34-spec-neon.md");
      fs.writeFileSync(spec34, "## 확정 불변 원칙\n- 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
      const siblingCmd = `orca orchestration worker-start --security-audit --task-title "task:secreview34-neon" --spec-file "${spec34}"`;
      assert.equal(checkBlindAuditGates({ tool_name: "Bash", cwd: tmp, tool_input: { command: siblingCmd } }).deny, false);
    } finally {
      if (fs.existsSync(wtSibling)) fs.rmSync(wtSibling, { recursive: true, force: true });
    }
  } finally {
    if (fs.existsSync(wtDir)) fs.rmSync(wtDir, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("5. policy-wiring-check + Antigravity/Claude 훅 응답 형식: 필수 섹션 누락 시 차단, 완비 시 통과", () => {
  const tmp = initTempRepo(DEFAULT_PROFILE);
  try {
    cmdVerify(tmp);
    const badSpec = path.join(tmp, "bad-spec.md");
    fs.writeFileSync(badSpec, "## 확정 불변 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
    const cmd = `orca orchestration worker-start --security-audit --task sec36 --spec-file "${badSpec}"`;

    // Claude snake_case 훅 실행
    const claudeRes = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } }),
      encoding: "utf8",
    });
    assert.equal(claudeRes.status, 0);
    const claudeOut = JSON.parse(claudeRes.stdout);
    assert.equal(claudeOut.hookSpecificOutput?.permissionDecision, "deny");
    assert.match(claudeOut.hookSpecificOutput.permissionDecisionReason, /policy-wiring-check/);

    // Antigravity camelCase 훅 실행
    const agyRes = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: cmd } }, cwd: tmp }),
      encoding: "utf8",
    });
    assert.equal(agyRes.status, 0);
    const agyOut = JSON.parse(agyRes.stdout);
    assert.equal(agyOut.decision, "deny");
    assert.match(agyOut.reason, /policy-wiring-check/);

    // 섹션 채운 뒤 통과
    fs.writeFileSync(badSpec, "## 확정 불변 원칙\n- 무결성\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
    const okRes = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ tool_name: "Bash", cwd: tmp, tool_input: { command: cmd } }),
      encoding: "utf8",
    });
    assert.equal(okRes.status, 0);
    assert.equal(okRes.stdout.trim(), "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("6. 봇 CWD 해소(audit-registry) + handoff-review-gate + review-handoff 동적 모델 + scope-freeze send 보강", async () => {
  const repo = initTempRepo(DEFAULT_PROFILE);
  const botCwd = fs.mkdtempSync(path.join(os.tmpdir(), "ba-botcwd-"));
  const tmpPrefix = fs.mkdtempSync(path.join(os.tmpdir(), "ba-handoff-tmp-"));
  const regFile = path.join(botCwd, "audit-registry.json");
  const cacheFile = path.join(botCwd, "jev-model-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({
    updatedAt: "2026-12-13",
    openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
  }), "utf8");
  const env = { ...process.env, BLIND_AUDIT_REGISTRY: regFile, JEV_MODEL_CACHE_FILE: cacheFile };

  try {
    cmdVerify(repo);
    cmdRegister(repo, {
      sessions: ["orca_session_id:ac1d74ac-0000-0000-0000-000000000000"],
      items: ["42"],
      tmpPrefixes: [tmpPrefix],
      env,
    });

    // (1) 봇 CWD에서 --item 으로 worker-start 시 레지스트리로 repo 찾아 policy-wiring-check 차단 확인
    const badSpec = path.join(tmpPrefix, "spec.md");
    fs.writeFileSync(badSpec, "## 확정 불변 원칙\n\n## 미활성/범위 외 기능\n- 없음\n", "utf8");
    const wsBlocked = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration worker-start --worktree current --item 42 --security-audit --spec-file "${badSpec}"` },
    }, { env });
    assert.equal(wsBlocked.deny, true);
    assert.match(wsBlocked.reason, /policy-wiring-check/);

    // (2) 봇 CWD에서 orca orchestration send: 스탬프 없음 → handoff-review-gate 차단
    const handoffFile = path.join(tmpPrefix, "handoff.md");
    fs.writeFileSync(handoffFile, "[치명] 인증 검사 보완 지시서\n", "utf8");
    const sendNoStamp = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${handoffFile}"` },
    }, { env });
    assert.equal(sendNoStamp.deny, true);
    assert.match(sendNoStamp.reason, /handoff-review-gate/);

    // (3) scope-freeze-gate: forbiddenNewPatterns 및 inactiveFeatures 차단
    const badHandoff = path.join(tmpPrefix, "bad-handoff.md");
    fs.writeFileSync(badHandoff, "[치명] ghost-experimental-flag 및 FORBIDDEN_CAP_999 추가\n", "utf8");
    const sendFrozen = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${badHandoff}"` },
    }, { env });
    assert.equal(sendFrozen.deny, true);
    assert.match(sendFrozen.reason, /scope-freeze-gate/);

    // (4) review-handoff: 동적 모델(gpt-6.3-astra) + effort "high" 전달 확인, REVISE 시 차단
    let seenCall = null;
    const revRevise = await cmdReviewHandoff(repo, {
      file: handoffFile,
      env,
      runner: (args) => {
        seenCall = args;
        return JSON.stringify({ verdict: "REVISE", summary: "단순화 필요", blockers: ["과잉 패치"], warnings: [] });
      },
    });
    assert.equal(seenCall.model, "gpt-6.3-astra");
    assert.equal(seenCall.effort, "high");
    assert.match(seenCall.prompt, /PRE-DISPATCH/i);
    assert.match(seenCall.prompt, /\(d-hard\)/);
    assert.match(seenCall.prompt, /Put in warnings \(MUST NOT put in blockers; return verdict: APPROVE\)/);
    assert.equal(revRevise.verdict, "REVISE");
    assert.ok(fs.existsSync(revRevise.reviewFile));

    const sendRevise = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${handoffFile}"` },
    }, { env });
    assert.equal(sendRevise.deny, true);
    assert.match(sendRevise.reason, /REVISE/);

    // (5) APPROVE 후 SHA-256 일치 시 통과, 1바이트 수정 시 SHA-256 불일치로 다시 차단
    await cmdReviewHandoff(repo, {
      file: handoffFile,
      env,
      runner: () => JSON.stringify({ verdict: "APPROVE", summary: "승인", blockers: [], warnings: [] }),
    });
    const sendApproved = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${handoffFile}"` },
    }, { env });
    assert.equal(sendApproved.deny, false);

    fs.appendFileSync(handoffFile, " ", "utf8");
    const sendTampered = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${handoffFile}"` },
    }, { env });
    assert.equal(sendTampered.deny, true);
    assert.match(sendTampered.reason, /일치하는 사전 검토 스탬프가 없습니다/);

    // (6) --dm 오버라이드 통과
    cmdOverride(repo, { gate: "handoff-review-gate", dm: `dm-${addRecord(projectId(repo))}`, reason: "사용자 직접 승인" });
    const sendOverride = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${handoffFile}"` },
    }, { env });
    assert.equal(sendOverride.deny, false);

    // (7) 미등록 외부 세션으로 보낼 때는 tmpPrefix / 본문 repo 경로가 있어도 오발동하지 않는다
    const extHandoff = path.join(tmpPrefix, "ext-bug.md");
    fs.writeFileSync(extHandoff, `[중간] ${repo} 예시 언급 문의\n`, "utf8");
    const sendExternalFromBot = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: botCwd,
      tool_input: { command: `orca orchestration send --to "orca_session_id:334ca221-0000-0000-0000-000000000000" --body-file "${extHandoff}"` },
    }, { env });
    assert.equal(sendExternalFromBot.deny, false);

    const sendExternalFromRepo = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: repo,
      tool_input: { command: `orca orchestration send --to "orca_session_id:334ca221-0000-0000-0000-000000000000" --body-file "${extHandoff}"` },
    }, { env });
    assert.equal(sendExternalFromRepo.deny, false);

    // (8) resolveCodexExecutable 이 Windows 에서 codex.js(node) 또는 유효한 실행 대상을 반환한다
    const resolved = resolveCodexExecutable();
    assert.ok(resolved.bin);
    if (process.platform === "win32" && resolved.prefixArgs.length > 0) {
      assert.equal(resolved.bin, process.execPath);
      assert.ok(fs.existsSync(resolved.prefixArgs[0]));
    }

    // (9) PowerShell / pwsh 도구 호출 및 git commit ; git push 체이닝 우회 차단
    fs.writeFileSync(path.join(repo, "ok.txt"), "ok\n", "utf8");
    git(["add", "ok.txt"], repo);
    git(["commit", "-m", "stale-stamp"], repo);
    const psPush = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ tool_name: "PowerShell", cwd: repo, tool_input: { command: "git push" } }),
      env,
      encoding: "utf8",
    });
    assert.equal(psPush.status, 0);
    assert.equal(JSON.parse(psPush.stdout).hookSpecificOutput?.permissionDecision, "deny");
    assert.match(JSON.parse(psPush.stdout).hookSpecificOutput.permissionDecisionReason, /contract-regression-gate/);

    fs.writeFileSync(path.join(repo, "ok2.txt"), "ok2\n", "utf8");
    git(["add", "ok2.txt"], repo);
    const chained = checkBlindAuditGates({
      tool_name: "pwsh",
      cwd: repo,
      tool_input: { command: 'git commit -m "ok2" ; git push' },
    }, { env });
    assert.equal(chained.deny, true);
    assert.match(chained.reason, /contract-regression-gate/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(botCwd, { recursive: true, force: true });
    fs.rmSync(tmpPrefix, { recursive: true, force: true });
  }
});

test("7. review-handoff 연속 REVISE 3회 초과 회로 차단기 + 사유 필수 리셋 + APPROVE 초기화", async () => {
  const repo = initTempRepo(DEFAULT_PROFILE);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ba-streak-"));
  const cacheFile = path.join(tmp, "jev-model-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({
    updatedAt: "2026-12-13",
    openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
  }), "utf8");
  const env = { ...process.env, JEV_MODEL_CACHE_FILE: cacheFile };
  const handoffFile = path.join(tmp, "handoff.md");

  try {
    let calls = 0;
    const reviseRunner = (n) => () => {
      calls++;
      return JSON.stringify({ verdict: "REVISE", summary: `수정 필요 #${n}`, blockers: [`블로커 #${n}`], warnings: [] });
    };

    // 1~3회 연속 REVISE 는 실행 및 카운트 누적
    for (let i = 1; i <= 3; i++) {
      fs.writeFileSync(handoffFile, `지시서 초안 v${i}\n`, "utf8");
      const r = await cmdReviewHandoff(repo, { file: handoffFile, env, runner: reviseRunner(i) });
      assert.equal(r.verdict, "REVISE");
      assert.equal(r.consecutiveRevises, i);
      assert.equal(r.maxConsecutiveRevises, 3);
    }
    assert.equal(calls, 3);

    // 4회차 호출 시 codex exec 를 실행하지 않고 즉시 차단
    fs.writeFileSync(handoffFile, "지시서 초안 v4 (지엽 수정)\n", "utf8");
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: handoffFile, env, runner: reviseRunner(4) }),
      /handoff-review-circuit-breaker.*근본 원인/s,
    );
    assert.equal(calls, 3, "4회차 차단 시 runner(codex exec)는 호출되면 안 된다");

    // 사유 없는 리셋은 거부
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: handoffFile, resetReviseStreak: true, reason: "   ", env, runner: reviseRunner(5) }),
      /빈 사유 거부/,
    );
    assert.equal(calls, 3);

    // 근본 원인 사유 포함 리셋 후 정상 재개 + APPROVE 시 카운터 초기화
    const afterReset = await cmdReviewHandoff(repo, {
      file: handoffFile,
      resetReviseStreak: true,
      reason: "공통 근본원인: 과잉 명세 제거 및 단일 경로 재설계",
      env,
      runner: () => {
        calls++;
        return JSON.stringify({ verdict: "APPROVE", summary: "재설계 승인", blockers: [], warnings: [] });
      },
    });
    assert.equal(calls, 4);
    assert.equal(afterReset.verdict, "APPROVE");
    assert.equal(afterReset.consecutiveRevises, 0);

    // APPROVE 로 초기화된 뒤 다시 REVISE 가 나면 1부터 다시 시작
    fs.writeFileSync(handoffFile, "후속 지시서\n", "utf8");
    const afterApproveRevise = await cmdReviewHandoff(repo, { file: handoffFile, env, runner: reviseRunner(6) });
    assert.equal(afterApproveRevise.consecutiveRevises, 1);

    // BLIND_AUDIT_MAX_REVISE 환경변수로 상한 재정의(예: 1회) 확인
    const envLimit1 = { ...env, BLIND_AUDIT_MAX_REVISE: "1" };
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: handoffFile, env: envLimit1, runner: reviseRunner(7) }),
      /상한\(1회\)/,
    );
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("8. single-high-issue-gate: 높음 이상 복수·혼재 차단, 단독 1건 무오탐 통과, 공용 세션 차단 vs new-child/dispatch 허용", async () => {
  const repo = initTempRepo(DEFAULT_PROFILE);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ba-single-"));
  const regFile = path.join(tmp, "audit-registry.json");
  const cacheFile = path.join(tmp, "jev-model-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({
    updatedAt: "2026-12-13",
    openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
  }), "utf8");
  const env = { ...process.env, BLIND_AUDIT_REGISTRY: regFile, JEV_MODEL_CACHE_FILE: cacheFile };

  try {
    cmdVerify(repo);
    cmdRegister(repo, {
      sessions: ["orca_session_id:ac1d74ac-0000-0000-0000-000000000000"],
      tmpPrefixes: [tmp],
      env,
    });

    // (a) 높음 이상 2건 묶음 차단 (review-handoff & send & worker-start)
    const twoHigh = path.join(tmp, "two-high.md");
    fs.writeFileSync(twoHigh, "## 원인 A [치명]\n- 수정 1\n\n## 원인 B [높음]\n- 수정 2\n", "utf8");
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: twoHigh, env, runner: () => "{}" }),
      /single-high-issue-gate.*2건/,
    );
    const sendTwo = checkBlindAuditGates({
      tool_name: "Bash", cwd: repo,
      tool_input: { command: `orca orchestration send --to "dispatch:ctx_123" --body-file "${twoHigh}"` },
    }, { env });
    assert.equal(sendTwo.deny, true);
    assert.match(sendTwo.reason, /single-high-issue-gate/);

    // (b) 높음 + 중간/낮음 혼재 차단 (H2+ 및 H1 [높음] + 목록 [낮음] 혼재 모두 차단)
    const mixed = path.join(tmp, "mixed.md");
    fs.writeFileSync(mixed, "## 원인 A [치명]\n- 수정 1\n\n## 부수 작업\n- [중간] 정리\n", "utf8");
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: mixed, env, runner: () => "{}" }),
      /single-high-issue-gate.*하위 등급/,
    );
    const h1Mixed = path.join(tmp, "h1-mixed.md");
    fs.writeFileSync(h1Mixed, "# 긴급 수정 [높음]\n\n- [낮음] 부수 정리\n", "utf8");
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: h1Mixed, env, runner: () => "{}" }),
      /single-high-issue-gate.*하위 등급/,
    );

    // (c) 단독 치명/높음 1건 통과 (H1 문서 제목 + H2 이슈 헤더 중복 + 배경 요약·백로그 분리 언급 포함해도 무오탐)
    const singleOk = path.join(tmp, "single-ok.md");
    fs.writeFileSync(singleOk, [
      "# R34 수정 지시서 — 원인 A [치명]",
      "",
      "## 배경 요약",
      "3모델 검수 결과 치명 1·높음 2 중 본 지시는 원인 A 1건만 다룸.",
      "",
      "## 대상 이슈 — 원인 A [치명]",
      "- 인증 경계 검증 누락 수정",
      "",
      "## 백로그 분리",
      "- [중간] 비-핵심 항목은 백로그로 분리",
      "",
    ].join("\n"), "utf8");
    const approved = await cmdReviewHandoff(repo, {
      file: singleOk,
      env,
      runner: () => JSON.stringify({ verdict: "APPROVE", summary: "단독 지시 승인", blockers: [], warnings: [] }),
    });
    assert.equal(approved.verdict, "APPROVE");

    // (d) 장기 공용 세션(ac1d74ac) 전송 차단 vs dispatch:* 및 --worktree new-child 워커 허용
    const sendShared = checkBlindAuditGates({
      tool_name: "Bash", cwd: repo,
      tool_input: { command: `orca orchestration send --to "orca_session_id:ac1d74ac-0000-0000-0000-000000000000" --body-file "${singleOk}"` },
    }, { env });
    assert.equal(sendShared.deny, true);
    assert.match(sendShared.reason, /장기 공용 세션/);

    const sendDedicated = checkBlindAuditGates({
      tool_name: "Bash", cwd: repo,
      tool_input: { command: `orca orchestration send --to "dispatch:ctx_dedicated_1" --body-file "${singleOk}"` },
    }, { env });
    assert.equal(sendDedicated.deny, false);

    const wsCurrent = checkBlindAuditGates({
      tool_name: "Bash", cwd: repo,
      tool_input: { command: `orca orchestration worker-start --worktree current --spec-file "${singleOk}"` },
    }, { env });
    assert.equal(wsCurrent.deny, true);
    assert.match(wsCurrent.reason, /new-child/);

    const wsNewChild = checkBlindAuditGates({
      tool_name: "Bash", cwd: repo,
      tool_input: { command: `orca orchestration worker-start --worktree new-child --spec-file "${singleOk}"` },
    }, { env });
    assert.equal(wsNewChild.deny, false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("9. prune-worktrees --include-merged-fixes: 병합 완료·깨끗한 r<N>*-fix/integrate 만 정리, 0커밋·미병합·미커밋·일반 브랜치 보호 + extractRoundNumber 정확도", () => {
  assert.equal(extractRoundNumber("id:87d92a65-1234-5678"), null);
  assert.equal(extractRoundNumber("AcmeApp 3모델 보안 재검토 36차"), 36);
  assert.equal(extractRoundNumber("secreview36-neon"), 36);
  assert.equal(extractRoundNumber("r34a-fix"), 34);

  const repo = initTempRepo(DEFAULT_PROFILE);
  const parent = path.dirname(repo);
  const wtMergedFix = path.join(parent, "r34a-fix");
  const wtIntegrate = path.join(parent, "r34-integrate");
  const wtSiblingZeroBeforeMerge = path.join(parent, "r34d-fix");
  const wtFreshZero = path.join(parent, "r35a-fix");
  const wtUnmerged = path.join(parent, "r34b-fix");
  const wtDirtyFix = path.join(parent, "r34c-fix");
  const wtFeature = path.join(parent, "feat-normal-branch");

  try {
    git(["worktree", "add", "-b", "r34a-fix", wtMergedFix], repo);
    git(["worktree", "add", "-b", "r34-integrate", wtIntegrate], repo);
    // 병렬 형제 0커밋 워크트리 r34d-fix 를 mainHead=A 시점에 먼저 생성 (이후 main 이 B 로 전진해도 보호되어야 함)
    git(["worktree", "add", "-b", "r34d-fix", wtSiblingZeroBeforeMerge], repo);
    git(["worktree", "add", "-b", "r34b-fix", wtUnmerged], repo);
    git(["worktree", "add", "-b", "r34c-fix", wtDirtyFix], repo);
    git(["worktree", "add", "-b", "feat/normal", wtFeature], repo);

    // r34a-fix 와 r34-integrate 에 커밋 후 main 에 --no-ff 병합 (wt.head !== mainHead)
    fs.writeFileSync(path.join(wtMergedFix, "fix-a.txt"), "a\n", "utf8");
    git(["add", "fix-a.txt"], wtMergedFix);
    git(["commit", "-m", "fix a"], wtMergedFix);
    git(["merge", "--no-ff", "r34a-fix", "-m", "merge r34a"], repo);

    fs.writeFileSync(path.join(wtIntegrate, "int.txt"), "int\n", "utf8");
    git(["add", "int.txt"], wtIntegrate);
    git(["commit", "-m", "integrate"], wtIntegrate);
    git(["merge", "--no-ff", "r34-integrate", "-m", "merge r34-integrate"], repo);

    // r35a-fix 는 방금 분기한 0커밋 신규 워크트리 (wt.head === mainHead)
    git(["worktree", "add", "-b", "r35a-fix", wtFreshZero], repo);

    // r34b-fix 에 미병합 커밋 추가
    fs.writeFileSync(path.join(wtUnmerged, "wip.txt"), "unmerged\n", "utf8");
    git(["add", "wip.txt"], wtUnmerged);
    git(["commit", "-m", "unmerged fix"], wtUnmerged);

    // r34c-fix 에 미추적 소스 파일 추가
    fs.writeFileSync(path.join(wtDirtyFix, "dirty.rs"), "fn main() {}\n", "utf8");

    // includeMergedFixes=false 면 before 유무와 무관하게 r<N>*-fix 는 건드리지 않는다
    const dryPrune = cmdPruneWorktrees(repo, { includeMergedFixes: false, orcaRm: () => false, untrackGortex: () => {} });
    assert.equal(dryPrune.removed.length, 0);

    const untracked = [];
    const res = cmdPruneWorktrees(repo, {
      includeMergedFixes: true,
      // orcaRm 이 디렉터리를 지운 뒤 false(non-zero) 를 반환해도 fatal: is not a working tree 로 중단되지 않고 진행해야 한다
      orcaRm: (p) => {
        if (path.basename(p) === "r34-integrate") {
          fs.rmSync(p, { recursive: true, force: true });
          return false;
        }
        return false;
      },
      untrackGortex: (p) => untracked.push(p),
    });

    const removedNames = res.removed.map((p) => path.basename(p)).sort();
    assert.deepEqual(removedNames, ["r34-integrate", "r34a-fix"]);
    assert.equal(fs.existsSync(wtMergedFix), false);
    assert.equal(fs.existsSync(wtIntegrate), false);
    assert.equal(fs.existsSync(wtSiblingZeroBeforeMerge), true, "main 전진(A->B) 전 분기한 0커밋 병렬 형제 워크트리는 보호되어야 한다");
    assert.equal(fs.existsSync(wtFreshZero), true, "방금 분기한 0커밋 워크트리는 보호되어야 한다");
    assert.equal(fs.existsSync(wtUnmerged), true, "미병합 워크트리는 보호되어야 한다");
    assert.equal(fs.existsSync(wtDirtyFix), true, "미추적 파일이 있는 워크트리는 보호되어야 한다");
    assert.equal(fs.existsSync(wtFeature), true, "일반 기능 브랜치는 보호되어야 한다");
    assert.equal(untracked.length, 2);
  } finally {
    for (const d of [wtMergedFix, wtIntegrate, wtSiblingZeroBeforeMerge, wtFreshZero, wtUnmerged, wtDirtyFix, wtFeature]) {
      if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
    }
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("10. 사전 상태 전이표·엣지케이스 전수 점검: 프롬프트 반영 + requiredHandoffSections 차단/통과 + single-high-issue-gate 정합", async () => {
  const profileWithHandoffReq = {
    ...DEFAULT_PROFILE,
    handoffReview: {
      ...DEFAULT_PROFILE.handoffReview,
      requiredHandoffSections: ["상태 전이|엣지케이스"],
    },
  };
  const repo = initTempRepo(profileWithHandoffReq);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ba-edge-"));
  const cacheFile = path.join(tmp, "jev-model-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({
    updatedAt: "2026-12-14",
    openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
  }), "utf8");
  const env = { ...process.env, JEV_MODEL_CACHE_FILE: cacheFile, BLIND_AUDIT_REGISTRY: path.join(tmp, "reg.json") };

  try {
    // 1) 상태 전이·엣지케이스 점검 섹션 누락/공백 시 review-handoff 즉시 차단
    const missingEdge = path.join(tmp, "missing-edge.md");
    fs.writeFileSync(missingEdge, "## 대상 이슈 — 권한 경계 버그 [치명]\n- 수정\n", "utf8");
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: missingEdge, env, runner: () => "{}" }),
      /상태 전이·엣지케이스 점검 섹션/,
    );

    const emptyEdge = path.join(tmp, "empty-edge.md");
    fs.writeFileSync(emptyEdge, "## 대상 이슈 — 권한 경계 버그 [치명]\n- 수정\n\n## 상태 전이 · 엣지케이스 점검\n\n", "utf8");
    await assert.rejects(
      () => cmdReviewHandoff(repo, { file: emptyEdge, env, runner: () => "{}" }),
      /상태 전이·엣지케이스 점검 섹션/,
    );

    // 2) 비어 있지 않은 상태 전이표 섹션 포함 시 single-high-issue-gate 와 충돌 없이 통과 + 프롬프트에 (e) 및 전수 점검 지시 포함
    const validEdge = path.join(tmp, "valid-edge.md");
    fs.writeFileSync(validEdge, [
      "## 분석 요약 (전이표 전체 식별 — 수정은 본 건만 단독 배정)",
      "- none/attempt/open/closed × 동일/증가/축소/유실/재시도 중 본 지시는 open×축소 1건만 다룸",
      "",
      "## 대상 이슈 — 상태 전이 버그 [치명]",
      "- open 상태에서 축소 입력 시 경계 검사 보완",
      "",
      "## 상태 전이 · 엣지케이스 점검",
      "- client(open) x server(active) x input(shrink): 기존 회귀 시험 T1 과 모순 없음 확인",
      "",
    ].join("\n"), "utf8");

    let seenPrompt = "";
    const r = await cmdReviewHandoff(repo, {
      file: validEdge,
      env,
      runner: ({ prompt }) => {
        seenPrompt = prompt;
        return JSON.stringify({ verdict: "APPROVE", summary: "전이표 확인 완료", blockers: [], warnings: [] });
      },
    });
    assert.equal(r.verdict, "APPROVE");
    assert.match(seenPrompt, /ACTIVE EDGE-CASE & STATE-TRANSITION AUDIT/);
    assert.match(seenPrompt, /\(e\)/);
    assert.match(seenPrompt, /State-transition \/ edge-case section present in handoff: YES/);

    // 3) handoff-review-gate (orca send) 에서도 APPROVE + 섹션 존재 시 통과 확인
    const sendOk = checkBlindAuditGates({
      tool_name: "Bash",
      cwd: repo,
      tool_input: { command: `orca orchestration send --to "dispatch:ctx_edge" --body-file "${validEdge}"` },
    }, { env });
    assert.equal(sendOk.deny, false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
