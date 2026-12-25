#!/usr/bin/env node
/**
 * blind-audit CLI — 계약 회귀 스탬프(verify), 회차 수렴 기록(record-round),
 * 워크트리 정리(prune-worktrees), 사용자 결정 우회(override), 상태 조회(status).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  currentHead,
  findRepoRoot,
  gitExec,
  handoffStampPath,
  loadAuditProfile,
  loadAuditRegistry,
  matchWorktreePattern,
  normalizeSessionKey,
  overridesPath,
  roundsPath,
  saveAuditRegistry,
  stampPath,
  suiteIds,
} from "../lib/blind-worker.mjs";
import { dmRecordError } from "../lib/dm-record.mjs";
import { hasNonEmptySection, validateSingleHighIssueContent } from "./gates.mjs";

function flagAll(args, name) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && i + 1 < args.length) out.push(args[++i]);
    else if (args[i].startsWith(`--${name}=`)) out.push(args[i].slice(name.length + 3));
  }
  return out;
}

function readJsonSafe(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

const MERGED_FIX_WT_RE = /^r(\d+)(?:[a-z0-9_-]*-fix|-integrate)$/i;

function parseWorktrees(repoRoot) {
  let out = "";
  try {
    out = gitExec(["worktree", "list", "--porcelain"], repoRoot);
  } catch {
    return [];
  }
  const items = [];
  let cur = null;
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) {
      if (cur) items.push(cur);
      cur = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (cur) items.push(cur);
      cur = { path: line.slice(9).trim(), branch: null, head: null };
    } else if (cur && line.startsWith("HEAD ")) {
      cur.head = line.slice(5).trim();
    } else if (cur && line.startsWith("branch ")) {
      cur.branch = line.slice(7).trim();
    }
  }
  if (cur) items.push(cur);
  return items;
}

function isMergedIntoMain(wtHead, resolvedRoot) {
  if (!wtHead) return false;
  try {
    const firstParents = gitExec(["rev-list", "--first-parent", "HEAD"], resolvedRoot)
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    // first-parent 이력(main 직계 커밋)에 wtHead 가 직접 있으면 0커밋 신규/형제 워크트리이므로 보호한다.
    if (firstParents.length === 0 || firstParents.includes(wtHead)) return false;
    gitExec(["merge-base", "--is-ancestor", wtHead, "HEAD"], resolvedRoot);
    return true;
  } catch {
    return false;
  }
}

function isCleanFixWorktree(wtPath) {
  if (!fs.existsSync(wtPath)) return true;
  try {
    const out = gitExec(["status", "--porcelain"], wtPath);
    const meaningful = out.split(/\r?\n/).map(l => l.trimEnd()).filter(Boolean).filter(line => {
      const p = line.slice(3).trim().replace(/\\/g, "/");
      return !/^(?:\.tmp|\.dotskills)(?:\/|$)/i.test(p);
    });
    return meaningful.length === 0;
  } catch {
    return false;
  }
}

function hasWorktreeLock(wtPath) {
  try {
    const dotGit = path.join(wtPath, ".git");
    if (!fs.existsSync(dotGit)) return false;
    const st = fs.statSync(dotGit);
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+)$/im.exec(fs.readFileSync(dotGit, "utf8"));
      if (m) return fs.existsSync(path.join(path.resolve(wtPath, m[1].trim()), "index.lock"));
    } else if (st.isDirectory()) {
      return fs.existsSync(path.join(dotGit, "index.lock"));
    }
  } catch {
    return true;
  }
  return false;
}

function defaultOrcaWorktreeRm(wtPath) {
  try {
    execFileSync("orca", ["worktree", "rm", "--worktree", `path:${wtPath}`, "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10000,
      windowsHide: true,
    });
    return !fs.existsSync(wtPath);
  } catch {
    return false;
  }
}

function defaultUntrackGortex(wtPath) {
  try {
    execFileSync("gortex", ["untrack", wtPath, "--confirm"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      windowsHide: true,
    });
  } catch { /* ignore */ }
}

export function extractRoundNumber(name) {
  const s = String(name || "");
  if (!s.trim()) return null;
  const patterns = [
    /(?:secreview|sr|round)[-_ ]?(\d{1,4})\b/i,
    /\br(\d{1,4})(?:[a-z0-9_-]|$)/i,
    /(\d{1,4})차/,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m && m[1]) return Number(m[1]);
  }
  return null;
}

export function cmdVerify(repoRoot) {
  const profile = loadAuditProfile(repoRoot);
  if (!profile) throw new Error(`audit-profile.json 을 찾을 수 없습니다: ${repoRoot}`);
  if (profile._parseError) throw new Error(`audit-profile.json 파싱 실패: ${profile._parseError}`);
  const head = currentHead(repoRoot);
  if (!head) throw new Error(`git HEAD 를 확인할 수 없습니다: ${repoRoot}`);

  const suites = Array.isArray(profile.requiredSuites) ? profile.requiredSuites : [];
  const results = [];
  for (const s of suites) {
    const name = typeof s === "string" ? s : String(s?.name || s?.cmd || "");
    const cmd = typeof s === "string" ? s : String(s?.cmd || "");
    if (!cmd) throw new Error(`스위트 명령이 비어 있습니다: ${name}`);
    execSync(cmd, { cwd: repoRoot, stdio: "inherit", windowsHide: true });
    results.push({ name, cmd, passed: true });
  }

  const stamp = {
    commit: head,
    passed: true,
    requiredSuites: suiteIds(suites),
    results,
    recordedAt: new Date().toISOString(),
  };
  writeJson(stampPath(repoRoot), stamp);
  return stamp;
}

export function cmdRecordRound(repoRoot, { round, commit, critical, high, files }) {
  const file = roundsPath(repoRoot);
  const data = readJsonSafe(file, { rounds: [] });
  const rounds = Array.isArray(data.rounds) ? data.rounds : [];
  const entry = {
    round: Number(round),
    commit: commit || currentHead(repoRoot) || "",
    critical: Number(critical) || 0,
    high: Number(high) || 0,
    files: (files || []).map(f => String(f).trim()).filter(Boolean),
    recordedAt: new Date().toISOString(),
  };
  const idx = rounds.findIndex(r => Number(r.round) === entry.round);
  if (idx >= 0) rounds[idx] = entry;
  else rounds.push(entry);
  rounds.sort((a, b) => Number(a.round) - Number(b.round));
  const next = { rounds };
  writeJson(file, next);
  return entry;
}

export function cmdPruneWorktrees(repoRoot, {
  before,
  archiveDir,
  includeMergedFixes = false,
  orcaRm = defaultOrcaWorktreeRm,
  untrackGortex = defaultUntrackGortex,
  isActive = null,
} = {}) {
  const profile = loadAuditProfile(repoRoot) || {};
  const pat = profile.blindWorktreePattern || "secreview*";
  const resolvedRoot = path.resolve(repoRoot);
  const archive = path.resolve(archiveDir || path.join(resolvedRoot, ".dotskills", "audit-archive"));
  const worktrees = parseWorktrees(resolvedRoot);
  const removed = [];
  const archived = [];
  const skipped = [];

  for (const wt of worktrees) {
    const wtPath = path.resolve(wt.path);
    if (wtPath.toLowerCase() === resolvedRoot.toLowerCase()) continue;
    const base = path.basename(wtPath);
    const isVerifyWt = /^wt-verify/i.test(base);
    const isBlindWt = matchWorktreePattern(base, pat);
    const isFixWt = MERGED_FIX_WT_RE.test(base);
    if (!isVerifyWt && !isBlindWt && !isFixWt) continue;

    if (isBlindWt && before != null) {
      const rNum = extractRoundNumber(base);
      if (rNum !== null && rNum >= Number(before)) continue;
    }
    if (isFixWt) {
      if (!includeMergedFixes) continue;
      if (before != null) {
        const rNum = extractRoundNumber(base);
        if (rNum !== null && rNum >= Number(before)) continue;
      }
      // 병합 완료 임시 수정 워크트리 안전 조건 3종 (fail-closed)
      if (!isMergedIntoMain(wt.head, resolvedRoot)) {
        skipped.push({ path: wtPath, reason: "unmerged-branch" });
        continue;
      }
      if (!isCleanFixWorktree(wtPath)) {
        skipped.push({ path: wtPath, reason: "uncommitted-changes" });
        continue;
      }
      if (hasWorktreeLock(wtPath) || (isActive && isActive(wtPath))) {
        skipped.push({ path: wtPath, reason: "active-process" });
        continue;
      }
    }

    if (!isFixWt && fs.existsSync(wtPath)) {
      for (const entry of fs.readdirSync(wtPath, { withFileTypes: true })) {
        if (entry.isFile() && /\.md$/i.test(entry.name) && entry.name.toLowerCase() !== "readme.md" && entry.name.toLowerCase() !== "claude.md") {
          fs.mkdirSync(archive, { recursive: true });
          const dest = path.join(archive, `${base}__${entry.name}`);
          fs.copyFileSync(path.join(wtPath, entry.name), dest);
          archived.push(dest);
        }
      }
    }

    let removedOk = false;
    if (isFixWt && typeof orcaRm === "function") {
      try { removedOk = Boolean(orcaRm(wtPath)); } catch { removedOk = false; }
    }
    if (!removedOk && fs.existsSync(wtPath)) {
      try {
        gitExec(["worktree", "remove", "--force", wtPath], resolvedRoot);
      } catch (err) {
        const msg = err?.message || String(err);
        if (fs.existsSync(wtPath) && !/is not a working tree/i.test(msg)) {
          throw err;
        }
      }
    }
    untrackGortex(wtPath);
    removed.push(wtPath);
  }
  try {
    gitExec(["worktree", "prune"], resolvedRoot);
  } catch { /* ignore */ }
  return { removed, archived, skipped };
}

export function cmdOverride(repoRoot, { gate, dm, reason }) {
  if (!gate || !dm) throw new Error("--gate 와 --dm 은 필수입니다.");
  const dmError = dmRecordError(repoRoot, [dm]);
  if (dmError) throw new Error(dmError);
  const file = overridesPath(repoRoot);
  const data = readJsonSafe(file, { overrides: [] });
  const list = Array.isArray(data.overrides) ? data.overrides : [];
  const entry = {
    gate: String(gate).trim(),
    dm: String(dm).trim(),
    reason: String(reason || "").trim(),
    commit: currentHead(repoRoot) || null,
    recordedAt: new Date().toISOString(),
  };
  list.push(entry);
  writeJson(file, { overrides: list });
  return entry;
}

export function cmdStatus(repoRoot) {
  const profile = loadAuditProfile(repoRoot);
  const stamp = fs.existsSync(stampPath(repoRoot)) ? readJsonSafe(stampPath(repoRoot), null) : null;
  const rounds = fs.existsSync(roundsPath(repoRoot)) ? readJsonSafe(roundsPath(repoRoot), { rounds: [] }) : { rounds: [] };
  const overrides = fs.existsSync(overridesPath(repoRoot)) ? readJsonSafe(overridesPath(repoRoot), { overrides: [] }) : { overrides: [] };
  const handoffStamp = fs.existsSync(handoffStampPath(repoRoot)) ? readJsonSafe(handoffStampPath(repoRoot), null) : null;
  const worktrees = parseWorktrees(repoRoot);
  return {
    repoRoot: path.resolve(repoRoot),
    head: currentHead(repoRoot),
    profile,
    stamp,
    handoffStamp,
    rounds: rounds.rounds || [],
    overrides: overrides.overrides || [],
    worktrees,
  };
}

export function cmdRegister(repoRoot, { sessions = [], items = [], tmpPrefixes = [], env = process.env } = {}) {
  const resolved = path.resolve(repoRoot);
  const reg = loadAuditRegistry(env);
  if (!reg.repos.some(r => path.resolve(r).toLowerCase() === resolved.toLowerCase())) {
    reg.repos.push(resolved);
  }
  for (const s of sessions) {
    const key = normalizeSessionKey(s);
    if (key) reg.sessions[key] = resolved;
  }
  for (const it of items) {
    const k = String(it || "").trim();
    if (k) reg.items[k] = resolved;
  }
  for (const tp of tmpPrefixes) {
    const p = path.resolve(String(tp || "").trim());
    if (!p) continue;
    if (!reg.tmpPrefixes.some(x => path.resolve(x.prefix).toLowerCase() === p.toLowerCase())) {
      reg.tmpPrefixes.push({ prefix: p, repo: resolved });
    }
  }
  const file = saveAuditRegistry(reg, env);
  return { file, repo: resolved, sessions: Object.keys(reg.sessions).length, items: Object.keys(reg.items).length, tmpPrefixes: reg.tmpPrefixes.length };
}

export async function resolveTopCodexModel(env = process.env) {
  const resolverUrl = new URL("../../jev/scripts/model-resolver.mjs", import.meta.url);
  const prevCache = process.env.JEV_MODEL_CACHE_FILE;
  const prevHome = process.env.DOTSKILLS_HOME;
  if (env.JEV_MODEL_CACHE_FILE) process.env.JEV_MODEL_CACHE_FILE = env.JEV_MODEL_CACHE_FILE;
  if (env.DOTSKILLS_HOME) process.env.DOTSKILLS_HOME = env.DOTSKILLS_HOME;
  try {
    const mod = await import(resolverUrl.href);
    return mod.resolveCachedModel("openai", "astra");
  } finally {
    if (prevCache === undefined) delete process.env.JEV_MODEL_CACHE_FILE;
    else process.env.JEV_MODEL_CACHE_FILE = prevCache;
    if (prevHome === undefined) delete process.env.DOTSKILLS_HOME;
    else process.env.DOTSKILLS_HOME = prevHome;
  }
}

export function parseReviewVerdict(rawOutput) {
  const txt = String(rawOutput || "").trim();
  const candidates = [];
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const firstBrace = txt.indexOf("{");
  const lastBrace = txt.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) candidates.push(txt.slice(firstBrace, lastBrace + 1));
  candidates.push(txt);

  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object" && (parsed.verdict === "APPROVE" || parsed.verdict === "REVISE")) {
        return {
          verdict: parsed.verdict,
          summary: String(parsed.summary || "").trim(),
          blockers: Array.isArray(parsed.blockers) ? parsed.blockers : [],
          warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
        };
      }
    } catch { /* try next */ }
  }
  return {
    verdict: "REVISE",
    summary: "검토 응답에서 구조화 JSON 판정(APPROVE|REVISE)을 파싱하지 못했습니다.",
    blockers: ["구조화 판정 JSON 누락"],
    warnings: [],
  };
}

export function resolveCodexExecutable() {
  if (process.platform !== "win32") {
    return { bin: "codex", prefixArgs: [] };
  }
  try {
    const out = execFileSync("where.exe", ["codex"], { encoding: "utf8", windowsHide: true });
    const lines = out.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (const p of lines) {
      if (/\.(?:cmd|bat)$/i.test(p)) {
        const jsEntry = path.join(path.dirname(p), "node_modules", "@openai", "codex", "bin", "codex.js");
        if (fs.existsSync(jsEntry)) return { bin: process.execPath, prefixArgs: [jsEntry] };
      }
      if (/\.exe$/i.test(p)) return { bin: p, prefixArgs: [] };
    }
    if (lines[0]) return { bin: lines[0], prefixArgs: [], useShell: /\.(?:cmd|bat)$/i.test(lines[0]) };
  } catch { /* fall through */ }
  return { bin: "codex.cmd", prefixArgs: [], useShell: true };
}

function normalizeFileKey(filePath) {
  const resolved = path.resolve(String(filePath || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveMaxReviseLimit(profile, env = process.env) {
  const raw = env?.BLIND_AUDIT_MAX_REVISE ?? profile?.handoffReview?.maxConsecutiveRevises ?? profile?.maxConsecutiveHandoffRevises;
  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 1) return n;
  }
  return 3;
}

export async function cmdReviewHandoff(repoRoot, {
  file,
  effort,
  resetReviseStreak = false,
  ownerOverride = null,
  reason = "",
  runner,
  env = process.env,
} = {}) {
  if (!file) throw new Error("--file <handoff.md> 가 필요합니다.");
  const resolvedRepo = path.resolve(repoRoot);
  const resolvedFile = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
  if (!fs.existsSync(resolvedFile)) throw new Error(`지시서 파일을 찾을 수 없습니다: ${resolvedFile}`);

  const content = fs.readFileSync(resolvedFile, "utf8");
  const singleHighErr = validateSingleHighIssueContent(content);
  if (singleHighErr) {
    const err = new Error(singleHighErr);
    err.exitCode = 2;
    throw err;
  }
  const sha256 = crypto.createHash("sha256").update(content, "utf8").digest("hex");
  const profile = loadAuditProfile(resolvedRepo) || {};
  const hr = profile.handoffReview || {};
  const reqHandoffSections = Array.isArray(hr.requiredHandoffSections) ? hr.requiredHandoffSections : [];
  if (reqHandoffSections.length > 0) {
    const missing = reqHandoffSections.filter(sec => !hasNonEmptySection(content, sec));
    if (missing.length > 0) {
      const names = missing.map(s => (typeof s === "string" ? s : s?.name || s?.pattern)).join(", ");
      const err = new Error(`[handoff-review-gate] 지시서에 필수 상태 전이·엣지케이스 점검 섹션이 없거나 비어 있습니다: ${names}`);
      err.exitCode = 2;
      throw err;
    }
  }
  const hasEdgeCaseSection = hasNonEmptySection(content, "상태\\s*전이|엣지\\s*케이스|edge[- ]?case|state[- ]?transition");
  const maxRevises = resolveMaxReviseLimit(profile, env);

  const sFile = handoffStampPath(resolvedRepo);
  const prev = fs.existsSync(sFile) ? readJsonSafe(sFile, {}) : {};
  const stamps = prev?.stamps && typeof prev.stamps === "object" ? prev.stamps : {};
  const streaks = prev?.streaks && typeof prev.streaks === "object" ? prev.streaks : {};
  const fileKey = normalizeFileKey(resolvedFile);

  if (resetReviseStreak || ownerOverride) {
    const trimmedReason = String(reason || "").trim();
    if (!trimmedReason) {
      throw new Error("연속 REVISE 이력을 리셋하려면 --reason \"<근본원인 요약>\" 이 반드시 필요합니다(빈 사유 거부).");
    }
    const dmError = ownerOverride ? dmRecordError(resolvedRepo, [ownerOverride], env) : null;
    if (dmError) throw new Error(dmError);
    streaks[fileKey] = {
      count: 0,
      lastResetAt: new Date().toISOString(),
      lastResetReason: trimmedReason,
      ...(ownerOverride ? { ownerOverride: String(ownerOverride).trim() } : {}),
      recentBlockers: [],
    };
    writeJson(sFile, { ...prev, stamps, streaks });
  }

  const curStreak = streaks[fileKey] || { count: 0, recentBlockers: [] };
  const curCount = Number(curStreak.count) || 0;
  if (curCount >= maxRevises) {
    const recentSummary = (Array.isArray(curStreak.recentBlockers) ? curStreak.recentBlockers : [])
      .map((entry, idx) => `  [${idx + 1}] ${(entry.blockers || []).join("; ") || "(블로커 없음)"}`)
      .join("\n");
    throw new Error(
      `[handoff-review-circuit-breaker] 동일 지시서(${path.basename(resolvedFile)})가 마지막 APPROVE 이후 연속 ${curCount}회 REVISE 되어 상한(${maxRevises}회)에 도달했습니다(codex exec 차단).\n` +
      `연속 ${maxRevises}회 REVISE 는 지엽적 문구 수정으로 수렴할 수 없는 구조적·근본 원인 문제입니다.\n` +
      `직전 블로커들의 공통 근본 원인을 먼저 진단하고, 지시서가 세부 구현을 과잉 명세해 코드와 충돌하는지 점검한 뒤 처음부터 근본 원인을 잡는 구조로 재설계하거나 사용자께 구조 결정을 보고하십시오.\n` +
      (recentSummary ? `최근 블로커 이력:\n${recentSummary}\n` : "") +
      `재설계 또는 사용자 결정 후 재개하려면 --reset-revise-streak --reason "<근본원인 요약>" (또는 --owner-override <dm-id> --reason "...") 을 지정하십시오.`,
    );
  }

  const usedEffort = String(effort || hr.effort || "high").trim();
  const reviewerModel = await resolveTopCodexModel(env);

  const policyDocs = Array.isArray(hr.policyDocs) ? hr.policyDocs : [];
  const inactiveFeatures = Array.isArray(hr.inactiveFeatures) ? hr.inactiveFeatures : [];
  const forbidden = Array.isArray(profile.forbiddenNewPatterns)
    ? profile.forbiddenNewPatterns.map(p => (typeof p === "string" ? p : p?.message || p?.pattern)).filter(Boolean)
    : [];

  const prompt = [
    "You are an independent defensive architecture and policy-consistency reviewer.",
    "IMPORTANT: This is a PRE-DISPATCH directional & policy-alignment review BEFORE launching an implementation worker, NOT a finished PR code review.",
    "The implementation worker will read the codebase, compile, and run tests to verify exact code details, and a 3-model blind audit will verify the finished implementation afterward.",
    "",
    `Policy docs to preserve: ${policyDocs.length ? policyDocs.join(", ") : "(none specified)"}`,
    `Inactive / out-of-scope features (must NOT be over-patched): ${inactiveFeatures.length ? inactiveFeatures.join(", ") : "(none specified)"}`,
    `Forbidden new patterns: ${forbidden.length ? forbidden.join(", ") : "(none specified)"}`,
    "",
    "STRICT BOUNDARY between blockers (verdict: REVISE) vs warnings (verdict: APPROVE with worker notes):",
    "Raise blockers (verdict: REVISE) ONLY when:",
    "  (a) It violates user-confirmed invariant policies or introduces hidden arbitrary caps / new user restrictions.",
    "  (b) It directs over-patching inactive/unwired features outside current scope.",
    "  (c) It proposes fragile structural workarounds (mixing metadata into cache JSON, inflating limits, unbounded state) or a wrong architectural direction that directly conflicts with core architecture.",
    "  (d-hard) It explicitly instructs breaking a core invariant security or billing contract.",
    "  (e) For state-machine / security / billing / recovery changes, it omits state-transition/edge-case analysis leaving an adjacent cell broken, OR introduces a direct contradiction with existing regression tests.",
    "",
    "ACTIVE EDGE-CASE & STATE-TRANSITION AUDIT:",
    "  - Do NOT evaluate only the single symptom mentioned; inspect the full State x Event transition matrix (client state x server state x input variation, e.g. none/attempt/open/closed x same/increase/shrink/missing/retry) and cross-check existing regression tests.",
    "  - Report missing adjacent edge cases or test contradictions in blockers (if core security/billing gap) or warnings (if minor worker note).",
    `  - State-transition / edge-case section present in handoff: ${hasEdgeCaseSection ? "YES" : "NO (flag missing matrix/adjacent cases if applicable to state-machine/security/billing/recovery)"}`,
    "",
    "Put in warnings (MUST NOT put in blockers; return verdict: APPROVE) when:",
    "  - A concise handoff omits internal call sites, line numbers, minor edge branches, backward-compatibility fallback wording, or test fixture setup lines.",
    "  - Implementation or test details can be naturally aligned by the worker reading the repository, compiling, and running tests.",
    "  - Do NOT demand exhaustive code-diff-level implementation details in a handoff directive.",
    "",
    'Respond with a JSON object: {"verdict":"APPROVE"|"REVISE","summary":"...","blockers":["..."],"warnings":["..."]}',
    "",
    "--- HANDOFF DIRECTIVE START ---",
    content,
    "--- HANDOFF DIRECTIVE END ---",
  ].join("\n");

  const runCodex = runner || (({ model, effort: eff, repo, prompt: p }) => {
    const { bin, prefixArgs, useShell } = resolveCodexExecutable();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ba-codex-out-"));
    const outFile = path.join(tmpDir, "last-message.txt");
    try {
      const stdout = execFileSync(bin, [
        ...prefixArgs,
        "exec",
        "-m", model,
        "-c", `model_reasoning_effort="${eff}"`,
        "--sandbox", "read-only",
        "-C", repo,
        "-o", outFile,
        "-",
      ], {
        input: p,
        encoding: "utf8",
        timeout: 600_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        ...(useShell ? { shell: true } : {}),
      });
      if (fs.existsSync(outFile)) {
        const msg = fs.readFileSync(outFile, "utf8").trim();
        if (msg) return msg;
      }
      return stdout;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const rawOut = await runCodex({ model: reviewerModel, effort: usedEffort, repo: resolvedRepo, prompt });
  const parsed = parseReviewVerdict(rawOut);
  const reviewFile = `${resolvedFile}.review.md`;
  const reviewBody = [
    `# Handoff Review (${parsed.verdict})`,
    "",
    `- File: ${resolvedFile}`,
    `- SHA-256: ${sha256}`,
    `- Reviewer: ${reviewerModel} (effort: ${usedEffort})`,
    `- Reviewed At: ${new Date().toISOString()}`,
    "",
    `## Summary`,
    parsed.summary || "(none)",
    "",
    `## Blockers (${parsed.blockers.length})`,
    ...(parsed.blockers.length ? parsed.blockers.map(b => `- ${b}`) : ["- (none)"]),
    "",
    `## Warnings (${parsed.warnings.length})`,
    ...(parsed.warnings.length ? parsed.warnings.map(w => `- ${w}`) : ["- (none)"]),
    "",
    `## Raw Output`,
    "```",
    String(rawOut || "").trim(),
    "```",
    "",
  ].join("\n");
  fs.writeFileSync(reviewFile, reviewBody, "utf8");

  const nowIso = new Date().toISOString();
  if (parsed.verdict === "APPROVE") {
    streaks[fileKey] = {
      count: 0,
      lastApprovedAt: nowIso,
      recentBlockers: [],
    };
  } else {
    const nextCount = curCount + 1;
    const prevBlockers = Array.isArray(curStreak.recentBlockers) ? curStreak.recentBlockers : [];
    streaks[fileKey] = {
      ...(streaks[fileKey] || {}),
      count: nextCount,
      lastRevisedAt: nowIso,
      recentBlockers: [...prevBlockers, { sha256, reviewedAt: nowIso, blockers: parsed.blockers }].slice(-maxRevises),
    };
  }
  const consecutiveRevises = streaks[fileKey].count;
  const record = {
    file: resolvedFile,
    sha256,
    reviewerModel,
    effort: usedEffort,
    verdict: parsed.verdict,
    summary: parsed.summary,
    reviewedAt: nowIso,
    reviewFile,
    blockers: parsed.blockers,
    warnings: parsed.warnings,
    consecutiveRevises,
    maxConsecutiveRevises: maxRevises,
  };
  stamps[sha256] = record;
  writeJson(sFile, { ...record, stamps, streaks });
  return record;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const repo = findRepoRoot(flagAll(args, "repo")[0] || process.cwd());
  try {
    if (cmd === "verify") {
      console.log(JSON.stringify(cmdVerify(repo), null, 2));
    } else if (cmd === "record-round") {
      const round = flagAll(args, "round")[0];
      if (!round) throw new Error("--round <N> 이 필요합니다.");
      const filesRaw = flagAll(args, "files")[0] || "";
      console.log(JSON.stringify(cmdRecordRound(repo, {
        round,
        commit: flagAll(args, "commit")[0],
        critical: flagAll(args, "critical")[0] || 0,
        high: flagAll(args, "high")[0] || 0,
        files: filesRaw ? filesRaw.split(",") : [],
      }), null, 2));
    } else if (cmd === "prune-worktrees") {
      const before = flagAll(args, "before")[0];
      const archiveDir = flagAll(args, "archive-dir")[0];
      const includeMergedFixes = args.includes("--include-merged-fixes");
      console.log(JSON.stringify(cmdPruneWorktrees(repo, {
        before: before != null ? Number(before) : null,
        archiveDir,
        includeMergedFixes,
      }), null, 2));
    } else if (cmd === "override") {
      console.log(JSON.stringify(cmdOverride(repo, {
        gate: flagAll(args, "gate")[0],
        dm: flagAll(args, "dm")[0],
        reason: flagAll(args, "reason")[0] || "",
      }), null, 2));
    } else if (cmd === "register") {
      const explicitRepo = flagAll(args, "repo")[0];
      if (!explicitRepo) throw new Error("--repo <path> 가 필요합니다.");
      console.log(JSON.stringify(cmdRegister(explicitRepo, {
        sessions: flagAll(args, "session").flatMap(s => s.split(",")),
        items: flagAll(args, "item").flatMap(s => s.split(",")),
        tmpPrefixes: flagAll(args, "tmp-prefix").flatMap(s => s.split(",")),
      }), null, 2));
    } else if (cmd === "review-handoff") {
      const explicitRepo = flagAll(args, "repo")[0] || repo;
      const file = flagAll(args, "file")[0];
      const effort = flagAll(args, "effort")[0];
      const resetReviseStreak = args.includes("--reset-revise-streak");
      const ownerOverride = flagAll(args, "owner-override")[0] || null;
      const reason = flagAll(args, "reason")[0] || "";
      console.log(JSON.stringify(await cmdReviewHandoff(explicitRepo, {
        file,
        effort,
        resetReviseStreak,
        ownerOverride,
        reason,
      }), null, 2));
    } else if (cmd === "status") {
      console.log(JSON.stringify(cmdStatus(repo), null, 2));
    } else {
      console.error("사용법: blind-audit.mjs <verify|record-round|prune-worktrees|override|register|review-handoff|status> [--repo <path>] ...");
      process.exit(2);
    }
  } catch (e) {
    console.error(`[blind-audit] ${e?.message || e}`);
    process.exit(Number(e?.exitCode) || 1);
  }
}

function isMain() {
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]); }
  catch { return false; }
}
if (isMain()) main();
