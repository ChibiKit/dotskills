#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");

export function readPluginVersion(pluginRoot = PLUGIN_ROOT) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8"));
    return String(pj.version || "0.0.0");
  } catch {
    return "0.0.0";
  }
}

export function stateDir(home = os.homedir()) {
  const base = process.env.DOTSKILLS_STATE_DIR || path.join(process.env.DOTSKILLS_HOME || path.join(home, ".dotskills"), "state");
  return path.join(base, "verify-harness");
}

export function projectKey(cwd) {
  const resolved = path.resolve(cwd);
  const norm = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const hash = crypto.createHash("sha256").update(norm).digest("hex").slice(0, 12);
  const slug = path.basename(resolved).replace(/[^a-zA-Z0-9._-]+/g, "_") || "root";
  return `${slug}-${hash}`;
}

export function statePath(cwd, home = os.homedir()) {
  return path.join(stateDir(home), `${projectKey(cwd)}.json`);
}

export function isProjectDir(cwd) {
  if (!cwd) return false;
  const resolved = path.resolve(cwd);
  const home = path.resolve(os.homedir());
  if (resolved.toLowerCase() === home.toLowerCase()) return false;
  const markers = [
    ".git", "package.json", "Cargo.toml", "pyproject.toml", "pytest.ini",
    "wrangler.toml", "wrangler.jsonc", ".claude", ".dualtrack", "JOURNAL.md", "MODULE_MAP.md",
  ];
  return markers.some(m => fs.existsSync(path.join(resolved, m)));
}

// 저장소 하위 어디든 상대경로 ref 로 끝나는 파일이 있는지 가볍게 찾는다.
// node_modules·.git·target 과 상태 디렉토리(.으로 시작)는 건너뛴다.
export function existsUnder(root, ref, { limitDirs = 4000 } = {}) {
  const want = ref.split(/[\\/]/).join("/");
  let seen = 0;
  const walk = (dir) => {
    if (seen++ > limitDirs) return false;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === ".git" || e.name === "target" || e.name.startsWith(".")) continue;
        if (walk(full)) return true;
      } else if (path.resolve(full).split(path.sep).join("/").endsWith("/" + want)) {
        return true;
      }
    }
    return false;
  };
  return walk(root);
}

// 문서에 적힌 경로가 실제로 "불일치"인지 판정한다(짐작 금지: 코드 관례를 따른다).
//  - 와일드카드·URL 은 대상 아님.
//  - 첫 세그먼트가 .으로 시작하는 상태/런타임 디렉토리(.journal/·.dualtrack/ 등)에 생기는
//    파일은 훅이 런타임에 만들므로 저장소에 없는 게 정상 — 불일치 아님.
//  - 루트 기준으로 있으면 불일치 아님.
//  - 루트에 없어도 저장소 하위 어디든 같은 상대경로로 존재하면(플러그인 내부 hooks/hooks.json
//    처럼 설명용으로 적힌 경로) 불일치 아님.
export function docRefMissing(root, ref, exists = rel => fs.existsSync(path.join(root, rel))) {
  if (!ref || ref.includes("*") || ref.startsWith("http")) return false;
  if (ref.split(/[\\/]/)[0].startsWith(".")) return false;
  if (exists(ref)) return false;
  return !existsUnder(root, ref);
}

export function readState(cwd, home = os.homedir()) {
  try {
    return JSON.parse(fs.readFileSync(statePath(cwd, home), "utf8"));
  } catch {
    return null;
  }
}

export function writeState(cwd, data, home = os.homedir()) {
  const file = statePath(cwd, home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  return file;
}

export function scanProject(cwd) {
  const root = path.resolve(cwd);
  const exists = rel => fs.existsSync(path.join(root, rel));
  const docs = ["README.md", "CLAUDE.md", "AGENTS.md", "MODULE_MAP.md", "JOURNAL.md", "CHECKLIST.md"].filter(exists);
  const manifests = ["package.json", "Cargo.toml", "pyproject.toml", "pytest.ini", "wrangler.toml", "wrangler.jsonc", "app/Cargo.toml"].filter(exists);

  const verifySkills = [];
  for (const base of [".claude/skills", ".codex/skills", ".agents/skills"]) {
    const dir = path.join(root, base);
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && e.name.startsWith("verify-") && fs.existsSync(path.join(dir, e.name, "SKILL.md"))) {
          verifySkills.push(`${base}/${e.name}/SKILL.md`);
        }
      }
    } catch { /* 없음 */ }
  }

  const commands = [];
  if (exists("package.json")) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
      for (const [k, v] of Object.entries(pkg.scripts || {})) {
        commands.push(`npm run ${k} -> ${v}`);
      }
    } catch { /* 무시 */ }
  }
  if (exists("pytest.ini") || exists("pyproject.toml")) commands.push("pytest");
  if (exists("Cargo.toml")) commands.push("cargo test");
  if (exists("app/Cargo.toml")) commands.push("cargo test --manifest-path app/Cargo.toml");
  if (exists(".wrangler") || exists("wrangler.toml") || exists("wrangler.jsonc")) commands.push("npx wrangler dev");
  if (exists("scripts/test-all.mjs")) commands.push("node scripts/test-all.mjs");
  if (exists("scripts/release-gate.mjs")) commands.push("node scripts/release-gate.mjs");

  const warnings = [];
  if (!docs.length) warnings.push("문서(README/CLAUDE/AGENTS) 없음");
  if (!verifySkills.length) warnings.push("프로젝트 전용 verify-* 스킬 없음");
  if (!commands.length) warnings.push("자동 감지된 실행/검증 명령 없음");

  // CLAUDE.md / AGENTS.md / README.md 안에 적힌 로컬 경로가 실제 존재하는지 가볍게 확인
  const missingRefs = [];
  for (const d of docs.filter(x => ["README.md", "CLAUDE.md", "AGENTS.md"].includes(x))) {
    try {
      const text = fs.readFileSync(path.join(root, d), "utf8");
      const matches = text.matchAll(/`([a-zA-Z0-9_.-]+\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.(?:py|mjs|js|ts|ps1|sh|md|toml|json))`/g);
      for (const m of matches) {
        if (docRefMissing(root, m[1], exists)) missingRefs.push(`${d}: \`${m[1]}\` 없음`);
        if (missingRefs.length >= 10) break;
      }
    } catch { /* 무시 */ }
  }

  return {
    root,
    version: readPluginVersion(),
    docs,
    manifests,
    verifySkills,
    hasGithooks: exists(".githooks"),
    commands,
    missingRefs,
    warnings,
  };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  let cwd = process.cwd();
  const idx = args.indexOf("--cwd");
  if (idx !== -1 && args[idx + 1]) cwd = args[idx + 1];
  const markDone = args.includes("--mark-done");
  const jsonOut = args.includes("--json");

  const report = scanProject(cwd);
  if (markDone) {
    const file = writeState(cwd, {
      cwd: report.root,
      checkedVersion: report.version,
      checkedAt: new Date().toISOString(),
      verifySkills: report.verifySkills,
    });
    report.markedFile = file;
  }

  if (jsonOut) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    console.log(`[verify-harness v${report.version}] ${report.root}`);
    console.log(`  문서: ${report.docs.join(", ") || "없음"}`);
    console.log(`  매니페스트: ${report.manifests.join(", ") || "없음"}`);
    console.log(`  검증 스킬: ${report.verifySkills.join(", ") || "없음"}`);
    console.log(`  실행·검증 명령: ${report.commands.join(" | ") || "없음"}`);
    if (report.missingRefs.length) console.log(`  문서-코드 불일치 의심: ${report.missingRefs.join("; ")}`);
    if (report.warnings.length) console.log(`  주의: ${report.warnings.join("; ")}`);
    if (report.markedFile) console.log(`  1회 점검 완료 기록: ${report.markedFile}`);
  }
}
