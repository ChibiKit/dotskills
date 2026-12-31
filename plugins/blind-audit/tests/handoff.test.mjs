import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { checkBlindAuditGates } from "../scripts/gates.mjs";
import { projectId } from "../../decision-memory/lib/project.mjs";
import { cmdOverride, cmdPruneWorktrees, cmdRegister, cmdReviewHandoff, cmdVerify, extractRoundNumber, resolveCodexExecutable } from "../scripts/blind-audit.mjs";
import { HOOK, addRecord, git, initTempRepo, DEFAULT_PROFILE } from "./support/repo.mjs";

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
