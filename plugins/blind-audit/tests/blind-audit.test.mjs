import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkBlindAuditGates } from "../scripts/gates.mjs";
import { openStore } from "../../decision-memory/lib/store.mjs";
import { projectId } from "../../decision-memory/lib/project.mjs";
import { cmdOverride, cmdPruneWorktrees, cmdRecordRound, cmdReviewHandoff, cmdVerify } from "../scripts/blind-audit.mjs";
import { HOOK, PJ_SESSION_START, PJ_COMPACT, DM_HOME, addRecord, git, initTempRepo, DEFAULT_PROFILE } from "./support/repo.mjs";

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
