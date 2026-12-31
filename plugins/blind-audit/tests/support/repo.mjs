/** blind-audit 시험들이 함께 쓰는 임시 저장소와 결정 기록. */
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openStore } from "../../../decision-memory/lib/store.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(HERE, "..", "..");
export const REPO_ROOT = path.resolve(PLUGIN_ROOT, "..", "..");
export const HOOK = path.join(PLUGIN_ROOT, "hooks-handlers", "on-pre-dispatch.mjs");
export const PJ_SESSION_START = path.join(REPO_ROOT, "plugins", "project-journal", "hooks-handlers", "on-session-start.mjs");
export const PJ_COMPACT = path.join(REPO_ROOT, "plugins", "project-journal", "hooks-handlers", "on-compact.mjs");

// 이 PC 의 실제 결정 기록을 읽지 않도록 시험 전용 저장소를 쓴다.
export const DM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ba-dm-"));
process.env.DOTSKILLS_HOME = DM_HOME;
delete process.env.DM_DB;
delete process.env.DM_CLI;
test.after(() => fs.rmSync(DM_HOME, { recursive: true, force: true }));

/** 시험용 결정 기록을 하나 만들고 번호를 돌려준다. */
export function addRecord(project, kind = "decision") {
  const store = openStore(path.join(DM_HOME, "decision-memory", `${project}.db`));
  try { return store.add(kind, { text: "시험용 기록" }).id; } finally { store.close(); }
}

export function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

export function initTempRepo(profile = null) {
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

export const DEFAULT_PROFILE = {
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
