import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTempDir, removeTempDir } from "./lib/tmp-cleanup.mjs";
import { hostlessEnv } from "./lib/hostless-env.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT), "..");
const SKIP = new Set(["node_modules", ".git", ".dualtrack", "target"]);
const TEMP_KEYS = ["TEMP", "TMP", "TMPDIR", "ACCEPT_TMP", "CHECKLIST_TMP", "DOC_CODE_TMP", "DOTSKILLS_TEST_TMP"];

const MIN_CONCURRENCY = 2;
// shortcut: 상한 12 — 시험 파일마다 자식 프로세스를 여럿 띄우고 시간 제한 시험도 있어 더 늘린 값은 재지 않았다. 32코어 PC 에서도 느리면 환경변수로 재 보고 올린다.
const MAX_CONCURRENCY = 12;

/** 함께 돌릴 시험 파일 수. DOTSKILLS_TEST_CONCURRENCY 가 있으면 그 값, 없으면 코어 수의 절반을 상·하한 안에서 쓴다. */
export function testConcurrency({ env = process.env, cores = os.availableParallelism() } = {}) {
  const raw = env.DOTSKILLS_TEST_CONCURRENCY?.trim();
  if (raw) {
    if (!/^[1-9]\d{0,2}$/.test(raw)) throw new Error(`DOTSKILLS_TEST_CONCURRENCY 는 1~999 의 정수여야 합니다: ${raw}`);
    return Number(raw);
  }
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(cores / 2)));
}

export const CONCURRENCY = testConcurrency();

function discover(root) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) walk(full);
      } else if (entry.name.endsWith(".test.mjs")) {
        files.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  walk(root);
  return files.sort();
}

export function makePlan(root = REPO_ROOT, files = discover(root)) {
  return { root, concurrency: CONCURRENCY, files, args: ["--test", `--test-concurrency=${CONCURRENCY}`, ...files] };
}

export function runTests(plan, { quiet = false } = {}) {
  const runRoot = createTempDir("dotskills-test-");
  try {
    const env = hostlessEnv();
    delete env.NODE_TEST_CONTEXT;
    env.JEV_NO_CLI_FALLBACK = "1"; // 시험이 이 PC 에 로그인된 CLI 로 실제 모델을 부르지 않게 한다
    if (process.platform === "win32") {
      // 일반 객체에는 Temp와 TEMP가 공존하지만 윈도우 자식은 하나만 받는다.
      for (const key of Object.keys(env)) {
        if (TEMP_KEYS.includes(key.toUpperCase())) delete env[key];
      }
    }
    for (const key of TEMP_KEYS) env[key] = runRoot;

    const result = spawnSync(process.execPath, plan.args, {
      cwd: plan.root,
      env,
      stdio: quiet ? "pipe" : "inherit",
      encoding: "utf8",
    });
    return { status: result.status ?? 1, output: quiet ? (result.stdout ?? "") + (result.stderr ?? "") : "" };
  } finally {
    removeTempDir(runRoot);
  }
}

if ((!process.env.NODE_TEST_CONTEXT || process.argv.includes("--list")) && process.argv[1] && path.resolve(process.argv[1]) === SCRIPT) {
  const plan = makePlan();
  console.log(`test-all: root=${plan.root} concurrency=${CONCURRENCY}`);
  if (process.argv.includes("--list")) {
    for (const file of plan.files) console.log(file);
  } else {
    const { status } = runTests(plan);
    // spawnSync 중 도착한 종료 신호를 처리할 기회를 준다.
    setImmediate(() => { process.exitCode = status; });
  }
}
