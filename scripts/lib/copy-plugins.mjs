/** copy-plugins — 저장소의 플러그인·개인 파일을 홈으로 복사하고 설치본 버전을 원본과 대조한다. */
import fs from "node:fs";
import path from "node:path";
import { installMap } from "./install-map.mjs";

// 기기별 상태는 저장소에 없다. 로컬에 있으면 그대로 둔다.
const KEEP_LOCAL = new Set([
  ".skill-index.json", ".skill-sync.json", ".skill-sync.json.lock",
  ".devops-security-manifest.json", ".sync-manifest.json", ".in_use",
  ".dotskills.json", ".dotskills-verdict.json",
]);

function listFiles(dir, rel = "", out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) listFiles(path.join(dir, e.name), r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** 줄바꿈만 다른 것은 같은 내용으로 본다. 저장소는 LF, Windows 작업본은 CRLF 다. */
function sameContent(a, b) {
  try {
    const norm = (p) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n").replace(/\s+$/, "");
    return norm(a) === norm(b);
  } catch { return false; }
}

/**
 * @param isOwned 전에 설치기가 놓았고 그대로인 파일인지. 원본에서 사라진 파일은 이것만 지운다.
 * @returns {{ok:boolean, written:number, skipped:number, newer:number, notes:string[]}}
 */
export function copyPlugins({ root, home, dotHome, hosts, isEnabled, retiredPlugins, dry, force, isOwned }) {
  let written = 0, skipped = 0, newer = 0, ok = true;
  const notes = [];
  const skillCopies = [];
  // 결정 기억 CLI(dm.mjs). 훅이 <DOTSKILLS_HOME>/decision-memory 에서 찾는다.
  if (isEnabled("decision-memory")) skillCopies.push([path.join(dotHome, "decision-memory"), "plugins/decision-memory"]);
  const destinationKey = dest => path.resolve(dest).toLowerCase();
  const placementFile = path.join(root, "skill-placement.json");
  const placement = fs.existsSync(placementFile) ? JSON.parse(fs.readFileSync(placementFile, "utf8")) : {};
  const placements = new Map(Object.entries(placement).map(([name, value]) => [name.toLowerCase(), value]));
  const skillEntry = dest => {
    const parent = path.dirname(dest), host = path.dirname(parent);
    return ["skills", "skills-archive"].includes(path.basename(parent)) &&
      [".claude", ".codex"].includes(path.basename(host)) && destinationKey(path.dirname(host)) === destinationKey(home);
  };
  const map = installMap(home).filter(([dest, src, owner]) => {
    if (owner && !isEnabled(owner)) return false;
    if (skillEntry(dest)) return isEnabled(path.posix.basename(src));
    return hosts.includes(path.relative(home, dest).startsWith(".codex") ? "codex" : "claude");
  });
  const mappedNames = new Set(map.filter(([dest, src]) => skillEntry(dest) && fs.existsSync(path.join(root, src)))
    .map(([dest]) => path.basename(dest).toLowerCase()));
  const requiredRoot = path.join(root, "required-skills");
  const requiredEntries = fs.existsSync(requiredRoot)
    ? fs.readdirSync(requiredRoot, { withFileTypes: true }).filter(entry =>
        entry.isDirectory() && !entry.name.startsWith(".") && !retiredPlugins.has(entry.name.toLowerCase()))
    : [];
  const legacyRequired = new Set(requiredEntries.map(entry => entry.name.toLowerCase()));
  const plannedNames = new Set();
  function addSkill(dest, src, name) {
    const spec = placements.get(name.toLowerCase());
    if (!spec) { if (hosts.includes("claude")) skillCopies.push([dest, src]); return; }
    const key = name.toLowerCase();
    if (plannedNames.has(key)) return;
    plannedNames.add(key);
    const hostLocations = Array.isArray(spec.hosts)
      ? spec.hosts.map(host => [host, spec.location])
      : Object.entries(spec.hosts || {});
    for (const [host, location] of hostLocations) {
      if (!["claude", "codex"].includes(host) || !hosts.includes(host)) continue;
      const target = location === "archive" ? "skills-archive" : "skills";
      skillCopies.push([path.join(home, `.${host}`, target, name), src]);
    }
  }
  for (const [dest, src] of map) {
    if (skillEntry(dest) && fs.existsSync(path.join(root, src))) {
      const name = path.basename(dest), key = name.toLowerCase();
      if (!placements.has(key) && legacyRequired.has(key)) continue;
      addSkill(dest, src, name);
    } else skillCopies.push([dest, src]);
  }
  for (const { name } of requiredEntries) {
    const source = `required-skills/${name}`;
    if (placements.has(name.toLowerCase())) {
      if (!mappedNames.has(name.toLowerCase())) addSkill("", source, name);
      continue;
    }
    for (const host of [".claude", ".codex"].filter(dir => hosts.includes(dir.slice(1)))) {
      // 기존 저장소에서는 required 사본이 같은 목적지의 저장소 사본보다 우선한다.
      skillCopies.unshift([path.join(home, host, "skills", name), source]);
    }
  }
  const seenDestinations = new Set();
  const verifyTargets = [];
  // 1단계(아무것도 바꾸지 않는다): 복사할 목적지를 정하고, 플러그인 폴더 중 로컬이 더 새것인 파일이 있는 곳은 통째로 보존한다.
  // 보존한 폴더는 복사도 옛 파일 정리도 하지 않고, 설치 뒤 버전 대조에서 거절(종료 코드 1)로 보고한다(검수 92c).
  const plan = [];
  for (const [dest, relSrc] of skillCopies) {
    const src = path.join(root, relSrc);
    if (!fs.existsSync(src)) { notes.push(`저장소에 없음: ${relSrc}`); continue; }
    if (seenDestinations.has(destinationKey(dest))) continue;
    seenDestinations.add(destinationKey(dest));
    if (dry && path.basename(path.dirname(dest)) === "skills-archive") {
      console.log(`[예정] 보관 위치 갱신: ${dest} ← ${relSrc}`);
    }
    const st = fs.statSync(src);
    const pairs = st.isFile()
      ? [[src, dest]]
      : listFiles(src).map(r => [path.join(src, r), path.join(dest, r)]);
    // 플러그인 폴더(plugin.json 있음)를 Claude·Codex 활성 스킬 폴더에 설치하면, 설치 뒤 버전을 원본과 대조하고
    // 전에 설치기가 놓았지만 원본에서 사라진 파일은 지운다.
    const pluginJson = path.join(src, ".claude-plugin", "plugin.json");
    let target = null;
    if (st.isDirectory() && fs.existsSync(pluginJson) &&
        skillEntry(dest) && path.basename(path.dirname(dest)) === "skills") {
      target = { dest, relSrc, pluginJson, files: new Set(listFiles(src)), preserved: false };
      target.preserved = !force && pairs.some(([s, d]) => {
        const base = path.basename(d);
        return base !== ".archive-manifest.json" && !KEEP_LOCAL.has(base) && fs.existsSync(d) && !sameContent(s, d) &&
          fs.statSync(d).mtimeMs > fs.statSync(s).mtimeMs + 1000;
      });
      verifyTargets.push(target);
    }
    plan.push({ pairs, target });
  }

  // 2단계: 복사. 보존한 폴더는 건드리지 않는다.
  for (const { pairs, target } of plan) {
    if (target?.preserved) {
      newer++;
      notes.push(`로컬이 더 새것이라 폴더 전체를 보존(복사·정리 안 함): ${path.relative(home, target.dest)}`);
      continue;
    }
    for (const [s, d] of pairs) {
      const base = path.basename(d);
      if (base === ".archive-manifest.json") continue;
      if (KEEP_LOCAL.has(base)) { skipped++; continue; }

      if (fs.existsSync(d)) {
        if (sameContent(s, d)) { skipped++; continue; }
        // 로컬이 더 새것이면 덮어쓰지 않는다. 이 기기에서 고친 것을 저장소가 지우면 안 된다.
        if (!force && fs.statSync(d).mtimeMs > fs.statSync(s).mtimeMs + 1000) {
          newer++;
          notes.push(`로컬이 더 새것이라 건너뜀: ${path.relative(home, d)}`);
          continue;
        }
      }
      if (!dry) {
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
      }
      written++;
    }
  }
  // 설치 뒤 정리·대조(2026-11-08, "버전은 항상 최신화한다"): 전에 놓았지만 원본에서 사라진 파일을 지우고, 각 목적지의 plugin.json 버전을 원본과 비교한다.
  // 우리가 놓은 적이 없는 파일은 사용자의 것이라 지우지 않는다. 점(.)으로 시작하는 파일(기기별 상태)과 node_modules·.git 도 둔다.
  const versionOf = file => { try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")).version ?? null; } catch { return null; } };
  const versionMismatches = [];
  const preservedTargets = [];
  for (const target of verifyTargets) {
    // 보존한 폴더(로컬 최신본)는 옛 파일 정리에서도 뺀다.
    for (const rel of dry || target.preserved || !fs.existsSync(target.dest) ? [] : listFiles(target.dest)) {
      if (target.files.has(rel) || path.basename(rel).startsWith(".") || KEEP_LOCAL.has(path.basename(rel))) continue;
      if (!isOwned(path.join(target.dest, rel))) { notes.push(`원본에 없지만 dotskills 가 놓은 파일이 아니라 남김: ${path.join(target.dest, rel)}`); continue; }
      fs.rmSync(path.join(target.dest, rel), { force: true });
      notes.push(`원본에 없는 옛 파일 삭제: ${path.join(target.dest, rel)}`);
    }
    const want = versionOf(target.pluginJson);
    const have = versionOf(path.join(target.dest, ".claude-plugin", "plugin.json"));
    if (!dry && want !== have) versionMismatches.push(`${target.dest}: 원본 ${want} ≠ 설치본 ${have ?? "없음"} (${target.relSrc})`);
    else if (!dry && target.preserved) preservedTargets.push(`${target.dest}: 로컬 수정본 보존 (${target.relSrc})`);
  }
  if (versionMismatches.length) {
    console.error(`설치본 버전이 원본과 다릅니다(${versionMismatches.length}곳). 로컬이 더 새것이면 --force 로 다시 설치하십시오:`);
    for (const line of versionMismatches) console.error(`  ${line}`);
    ok = false;
  }
  if (preservedTargets.length) {
    console.error(`설치 미완료: 로컬 수정본을 보존한 목적지가 있어 원본과 다릅니다(${preservedTargets.length}곳). 원본으로 되돌리려면 --force 로 다시 설치하십시오:`);
    for (const line of preservedTargets) console.error(`  ${line}`);
    ok = false;
  }
  if (!versionMismatches.length && !preservedTargets.length && verifyTargets.length && !dry) console.log(`설치본 버전 대조: ${verifyTargets.length}곳 모두 원본과 같음`);


  return { ok, written, skipped, newer, notes };
}
