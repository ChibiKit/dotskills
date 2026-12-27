/**
 * 저장소 `skills/<name>/` 를 단일 원본으로 삼는 "독립(standalone) 스킬"을 다섯 호스트의
 * 스킬 디렉터리로 배치하는 공용 엔진이다. task-observer·humanizer-ko 처럼 외부 출처를
 * 경량 재작성한 스킬이 이 엔진을 공유한다(각 스킬은 얇은 래퍼로 skillName 만 넘긴다):
 *
 *   - Claude Code  : ~/.claude/skills/<name>
 *   - Codex        : ~/.codex/skills/<name>
 *   - Antigravity  : <AGY/ANTIGRAVITY/GEMINI_CONFIG_DIR|~/.gemini/config>/skills/<name>
 *   - OpenCode     : ~/.config/opencode/skills/<name>
 *   - Grok CLI     : <GROK_HOME|~/.grok>/skills/<name>
 *
 * Claude·Codex·OpenCode 는 저장소의 기존 스킬 배치 규약(install.mjs 의 addSkill)과 똑같이
 * 홈 기준으로 해석한다 — 스킬 배치는 CLAUDE_HOME·CODEX_HOME 을 보지 않고 `~/.claude`·
 * `~/.codex` 를 쓴다(훅 설치기만 그 환경변수를 존중한다). Antigravity 는 저장소의 공용
 * 탐색기 discoverAgyConfigDirs 로 `~/.gemini/config`(및 지정된 환경변수)를 찾는다. 절대
 * 경로를 코드에 박지 않는다. 원본에서 사라진 파일은 전에 설치기가 놓은 것(isOwned)만 지운다.
 * 같은 자리에 사용자가 만들었거나 고친 다른 내용의 파일이 있으면 state/disabled/<시각>/ 에 복사해 둔 뒤 덮어쓴다.
 * 사용자가 넣은 파일, 점(.)으로 시작하는 기기별 상태 파일과 .git·node_modules 는 둔다.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copyAside, disabledDir, discoverAgyConfigDirs, grokHome } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";

const SKIP_DIR = new Set([".git", "node_modules"]);

function listFiles(dir, rel = "", out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP_DIR.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) listFiles(path.join(dir, e.name), r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}

function pruneEmpty(dir, stopAt) {
  let cur = dir;
  const stop = path.resolve(stopAt);
  while (path.resolve(cur).length > stop.length && path.resolve(cur).startsWith(stop)) {
    try { if (fs.readdirSync(cur).length) return; fs.rmdirSync(cur); } catch { return; }
    cur = path.dirname(cur);
  }
}

/**
 * 원본 트리를 목적지에 맞춘다. 바이트가 같은 파일은 건너뛴다.
 * 우리가 놓은 그대로가 아닌 파일은 keep(file) 로 남긴 뒤에만 덮어쓰고, 남기지 못하면 멈춘다.
 */
function syncTree(srcDir, destDir, { dry, isOwned, keep }) {
  const srcFiles = new Set(listFiles(srcDir));
  let written = 0, removed = 0;
  for (const rel of srcFiles) {
    const s = path.join(srcDir, ...rel.split("/"));
    const d = path.join(destDir, ...rel.split("/"));
    const sb = fs.readFileSync(s);
    const db = fs.existsSync(d) ? fs.readFileSync(d) : null;
    if (db && sb.equals(db)) continue;
    if (db && !isOwned(d)) keep(d);
    if (!dry) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.writeFileSync(d, sb);
      if (process.platform !== "win32") fs.chmodSync(d, fs.statSync(s).mode & 0o777);
    }
    written++;
  }
  // 원본에서 사라진 옛 파일 삭제(우리가 놓지 않은 파일·점 파일·.git·node_modules 는 보존).
  if (fs.existsSync(destDir)) {
    for (const rel of listFiles(destDir)) {
      if (srcFiles.has(rel)) continue;
      if (rel.split("/").some(seg => seg.startsWith("."))) continue;
      const p = path.join(destDir, ...rel.split("/"));
      if (!isOwned(p)) continue;
      if (!dry) { fs.rmSync(p, { force: true }); pruneEmpty(path.dirname(p), destDir); }
      removed++;
    }
  }
  return { written, removed };
}

/**
 * 저장소 `skills/<skillName>/` 를 다섯 호스트로 배치한다.
 * @param {{skillName:string, root:string, home?:string, env?:NodeJS.ProcessEnv, dry?:boolean, isOwned?:(file:string)=>boolean}} opts isOwned 를 주지 않으면 아무것도 지우지 않는다
 * @returns {{ok:boolean, notes:string[], targets:{host:string,dest:string,written:number,removed:number}[], replaced:string[]}} replaced 는 원래 있던 것을 남겨 두고 덮어쓴 파일
 */
export function installStandaloneSkill({
  skillName,
  root,
  source = null,
  home = os.homedir(),
  env = process.env,
  dry = false,
  hosts = ALL_HOSTS,
  isOwned = () => false,
} = {}) {
  const notes = [];
  const targets = [], replaced = [], aside = disabledDir({ home, env });
  const keep = (file) => { if (!dry) copyAside(file, aside, home); replaced.push(file); };
  let ok = true;

  if (!skillName) {
    return { ok: false, notes: ["오류: skillName 이 없습니다"], targets, replaced };
  }

  const src = source ?? path.join(root, "skills", skillName);
  if (!fs.existsSync(path.join(src, "SKILL.md"))) {
    return { ok: false, notes: [`오류: ${skillName} 원본이 없습니다(${src})`], targets, replaced };
  }

  // 스킬 배치는 홈 기준(install.mjs addSkill 과 동일). 훅과 달리 CLAUDE_HOME·CODEX_HOME 을 보지 않는다.
  const agyDirs = discoverAgyConfigDirs({ home, env });
  const hostRoots = [
    ["claude", path.join(home, ".claude", "skills")],
    ["codex", path.join(home, ".codex", "skills")],
    ["opencode", path.join(home, ".config", "opencode", "skills")],
    ...agyDirs.map(dir => ["antigravity", path.join(dir, "skills")]),
    ["grok", path.join(grokHome({ home, env }), "skills")],
  ].filter(([host]) => hosts.includes(host));

  for (const [host, skillsRoot] of hostRoots) {
    const dest = path.join(skillsRoot, skillName);
    try {
      const { written, removed } = syncTree(src, dest, { dry, isOwned, keep });
      targets.push({ host, dest, written, removed });
      if (written || removed) {
        notes.push(`${host} ${skillName} 배치: ${dest} (쓰기 ${written} · 삭제 ${removed})`);
      }
    } catch (e) {
      ok = false;
      notes.push(`오류: ${host} ${skillName} 배치 실패(${dest}): ${e?.message || e}`);
    }
  }

  if (replaced.length) notes.push(`${skillName}: 설치기가 놓은 그대로가 아닌 파일 ${replaced.length}개를 보관하고 덮어씀(보관: ${aside})`);
  if (!notes.length) notes.push(`${skillName}: 대상 호스트 모두 원본과 같음(${targets.length}곳)`);
  return { ok, notes, targets, replaced };
}
