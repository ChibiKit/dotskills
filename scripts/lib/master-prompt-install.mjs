/**
 * master-prompt — 2단 마스터 프롬프트 배포.
 *
 * 상시 지시문은 host-instructions.mjs 의 BLOCKS 에서, 온디맨드 스킬은 저장소 `skills/master-prompt/`에서,
 * 웹 복붙본은 그 안의 `references/protocol.md`(영문 정본)에서 가져온다.
 *
 *   1층(상시 주입)  : 다섯 호스트의 글로벌 지시문 파일에 핵심 원칙을 마커 기반 멱등
 *                     블록으로 최상단에 배치·갱신한다. 기존 사용자 내용과 다른 마커
 *                     블록(예: censor_unlock-prevention)은 건드리지 않는다.
 *       - Claude Code  : ~/.claude/CLAUDE.md
 *       - Codex        : ~/.codex/AGENTS.md
 *       - Antigravity  : ~/.gemini/GEMINI.md
 *       - OpenCode     : ~/.config/opencode/AGENTS.md
 *       - Grok CLI     : <GROK_HOME|~/.grok>/AGENTS.md
 *   2층(온디맨드)   : `skills/master-prompt/` 를 공용 엔진 installStandaloneSkill 로
 *                     다섯 호스트의 skills/ 로 배치한다(task-observer·humanizer-ko 와 동일).
 *   웹 복붙본        : <DOTSKILLS_HOME|~/.dotskills>/MASTER_PROMPT.md 에 영문 정본
 *                     단일 파일을 멱등 동기화한다(ChatGPT/Claude/Gemini 웹 UI 복붙용).
 *
 * 절대 경로를 코드에 박지 않는다 — 홈·DOTSKILLS_HOME 은 인자/환경변수로 주입한다.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadLocalState, pathKey } from "../dotskills-config.mjs";
import { checkWriteTarget, writeTextAtomic } from "./hook-files.mjs";
import {
  backupBytes, claudeCompatOff, beginMarker, BLOCKS, BrokenMarkerError, endMarker, fileGuard, firstEol, globalInstructionFiles,
  instructionSources, instructionStateDir, markerId, parseInstructionSegments, readInstructionFile, renderBlock, sha256, stateId,
} from "./host-instructions.mjs";
import { ALL_HOSTS } from "./machine.mjs";
import { installStandaloneSkill } from "./standalone-skill-install.mjs";

export { globalInstructionFiles };

const SKILL_NAME = "master-prompt";

// 손으로 복붙된 비마커 섹션 중 공통 블록들이 대체하는 것들의 정확한 헤딩.
// 헤딩이 정확히 일치하고, 본문의 모든 줄이 우리가 배포한 줄일 때만 흡수한다. 한 줄이라도 다르면 사용자가 더한
// 규칙일 수 있으므로 남기고, `dotskills doctor --instructions` 가 골라서 정리할 항목(legacy-section)으로 알린다.
// "한국어 답변 상시 규칙"은 RULE.md(매 턴 주입)와 사실상 같은 짧은 중복이라 흡수한다.
// "한국어 출력 상시 규칙"(번역투·AI 관용구 제거 등 상세 humanize 지침)과 codemap 탐색
// 원칙은 RULE.md 에 없는 고유 내용이라 흡수하지 않고 보존한다.
const ABSORB_HEADINGS = [
  "# 하드코딩 금지 상시 규칙 (최상위 — 예외 없음)",
  "# 내부 환경 우선 조사 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
  "# 기억·업무일지 공통 규칙 (Claude Code · Codex · Antigravity · OpenCode)",
  "# 한국어 답변 상시 규칙 (무조건 적용 — 예외 없음)",
  // 짐작 금지: 거짓 "강제 훅" 문구를 뺀 정본 블록(dotskills-noguess)이 대체한다.
  "# 짐작 금지 구현 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
];
// 프로젝트 전용·일회성 규칙의 헤딩. 저장소에는 이름을 두지 않고 state/local.json 의 projectRuleHeadings 로 받는다.
// 기본은 건드리지 않는다. --prune-project-rules 일 때만 흡수하고 해당 프로젝트로 이관하라고 안내한다.

/**
 * 마커로 감싼 블록 하나를 멱등 삽입·갱신한다.
 *  - 블록이 이미 있으면 그 자리에서 내용만 교체한다(위치·나머지 보존, 줄바꿈은 그 블록의 것).
 *  - 없으면 anchor(앞 블록의 END 마커) 바로 뒤에, 그 블록이 없으면 최상단(BOM 뒤)에 붙인다.
 *  - 짝이 맞지 않거나 겹친 마커가 파일에 하나라도 있으면 BrokenMarkerError 를 던지고 아무것도 바꾸지 않는다.
 * 같은 입력이면 같은 출력이라 재실행 시 바이트가 같다.
 */
export function upsertBlock(content, begin, end, body, { anchor = "" } = {}) {
  const id = markerId(begin);
  if (!id || end !== endMarker(id)) throw new TypeError(`마커 한 쌍이 아닙니다: ${begin} ${end}`);
  const { bom, eol, segments, issues } = parseInstructionSegments(content);
  const found = (name) => segments.filter((segment) => segment.id === name && segment.kind !== "broken");
  // 우리 블록의 중복은 파서가 이미 알렸다.
  const again = found(id).slice(1).filter((segment) => !segment.duplicate).map(({ line }) => ({ reason: "duplicate-marker", marker: id, line }));
  if (issues.length || again.length) throw new BrokenMarkerError([...issues, ...again]);

  const [present] = found(id), [before] = present ? [] : found(markerId(anchor));
  const put = (target, build) => bom + segments.map((segment) => {
    if (segment !== target) return segment.raw;
    const tail = /(?:\r?\n)?$/.exec(segment.raw)[0];
    return build(segment.raw.slice(0, segment.raw.length - tail.length)) + tail;
  }).join("");
  if (present) return put(present, () => renderBlock(id, body, firstEol(present.raw) || eol));
  const block = renderBlock(id, body, eol);
  if (before) return put(before, (raw) => raw + eol + eol + block);
  return bom + block + eol + (segments.length ? eol + content.slice(bom.length) : "");
}

const upsertOwned = (content, { id, body }, host, anchor, options) => upsertBlock(content, beginMarker(id), endMarker(id), body(host, options), { anchor: anchor ? endMarker(anchor.id) : "" });

/** 1층 핵심 원칙 블록을 넣거나 갱신한다. 없으면 파일 최상단에 붙인다. */
export const upsertPrinciplesBlock = (content) => upsertOwned(content, BLOCKS[0]);

/**
 * 손으로 복붙된 비마커 섹션을 제거한다. 제목 줄이 글자까지 같을 때만 지운다(줄 끝의 스페이스·탭만 무시한다).
 * 섹션은 제목 줄부터 다음 제목(어느 레벨이든)이나 마커 직전까지다. 코드 울타리 안의 제목은 본문이다.
 */
export const removeHeadingSection = (content, heading) => removeSections(content, (segment) => hasHeading(segment, heading));

const hasHeading = (segment, heading) => segment.kind === "manual" && segment.heading?.replace(/[ \t]+$/, "") === heading;
function removeSections(content, matches) {
  const { bom, segments } = parseInstructionSegments(content);
  return bom + segments.filter((segment) => !matches(segment)).map((segment) => segment.raw).join("");
}

const linesOf = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
// 짐작 금지 절의 옛 본문. 등록되지 않은 훅을 있다고 적은 줄이라 블록으로 바꾼다.
const RETIRED_LINES = ["- 짐작하려 하면 강제 훅이 짐작하는 사고를 즉시 멈추고 원인 파악으로 되돌린다."];
const SHIPPED_LINES = new Set([...RETIRED_LINES, ...BLOCKS.flatMap(({ body }) => ALL_HOSTS.flatMap((host) => linesOf(body(host))))]);
/** 예전에 손으로 붙인 공통 규칙의 절인지. */
export const isLegacySection = (segment) => ABSORB_HEADINGS.some((heading) => hasHeading(segment, heading));
/** 그 절을 지워도 잃는 줄이 없는지. */
const isRedundant = (segment) => isLegacySection(segment) && linesOf(segment.raw.slice(segment.heading.length)).every((line) => SHIPPED_LINES.has(line));

/**
 * 한 호스트 파일 내용에 보안·짐작 금지·기억 블록을 단일 원천에서 멱등 주입한다.
 *  - 먼저 손 복붙 비마커 섹션(ABSORB_HEADINGS) 가운데 블록과 겹치기만 하는 것을 흡수한다.
 *    사용자가 골라 적은 pruneHeadings 의 프로젝트 전용 규칙은 내용과 관계없이 흡수한다.
 *  - 그다음 공통 블록을 principles 블록 뒤(없으면 최상단)에 차례로 둔다.
 *  - censor_unlock 등 그 밖의 사용자 마커·섹션은 건드리지 않는다.
 */
export function upsertCommonBlocks(content, host, { pruneHeadings = [], ...options } = {}) {
  let out = removeSections(content, (segment) => isRedundant(segment) || pruneHeadings.some((heading) => hasHeading(segment, heading)));
  for (const [index, block] of BLOCKS.entries()) if (index) out = upsertOwned(out, block, host, BLOCKS[index - 1], options);
  return out;
}

const grokAgent = {
  id: "dotskills-grok-worklog",
  body: (_host, { journal = true } = {}) => journal
    ? "For Grok sessions, use --agent grok when appending to the inherited worklog."
    : "Grok inherits the managed rules from Claude.",
};
export const isGrokAgent = segment => segment?.kind === "foreign" && segment.id === grokAgent.id &&
  [true, false].some(journal => segment.raw.trimEnd() === renderBlock(grokAgent.id, grokAgent.body("grok", { journal }), firstEol(segment.raw)));

/** 이 모듈이 넣은 블록과 그 뒤의 빈 줄 하나만 뺀다. 넣을 때처럼 마커가 하나라도 손상됐으면 BrokenMarkerError 를 던진다. 우리 블록이 남의 블록 안의 예시일 수 있다. */
export function removeCommonBlocks(content) {
  const { bom, segments, issues } = parseInstructionSegments(content);
  if (issues.length) throw new BrokenMarkerError(issues);
  return bom + segments.map((segment, index) => {
    if (segment.kind === "owned" || isGrokAgent(segment)) return "";
    return segments[index - 1]?.kind === "owned" || isGrokAgent(segments[index - 1]) ? segment.raw.replace(/^\r?\n/, "") : segment.raw;
  }).join("");
}

/**
 * 2단 마스터 프롬프트를 로컬에 설치한다.
 * @param {{root:string, home?:string, env?:NodeJS.ProcessEnv, dry?:boolean}} opts
 * @returns {{ok:boolean, notes:string[], tier1:{host:string,file:string,written:boolean,created?:boolean}[],
 *            skill:object, web:{file:string,written:boolean}}}
 */
export function installMasterPrompt({
  root,
  home = os.homedir(),
  env = process.env,
  dry = false,
  pruneProjectRules = false,
  journal = true,
  hosts = ALL_HOSTS,
  isOwned,
} = {}) {
  const notes = [];
  let ok = true;

  const protocol = path.join(root, "skills", SKILL_NAME, "references", "protocol.md");
  if (!fs.existsSync(protocol)) {
    return {
      ok: false,
      notes: [`오류: ${SKILL_NAME} 원본이 없습니다(${protocol})`],
      tier1: [],
      skill: { ok: false, notes: [], targets: [] },
      web: { file: "", written: false },
    };
  }

  // ---- 1층: 다섯 호스트 글로벌 지시문 파일에 핵심 원칙 블록 삽입·갱신 ----
  const sources = instructionSources({ home, env });
  const claude = sources.find(source => source.host === "claude");
  const globalFiles = sources.filter((source) => source.role === "source" && (hosts.includes(source.host) ||
    (source.host === "grok" && hosts.includes("claude") && source.writable && fs.existsSync(source.file))));
  const pruneHeadings = pruneProjectRules ? loadLocalState({ env, home }).projectRuleHeadings : [];
  const tier1 = [];
  const dotHome = env.DOTSKILLS_HOME || path.join(home, ".dotskills"), backupDir = instructionStateDir(dotHome, `install-${stateId()}`);
  const owners = new Map(), pending = [];
  for (const { host, file, writable, compatConfig } of globalFiles) {
    // 링크로 이어진 파일에 두 번 쓰면 호스트별 이름이 번갈아 바뀐다. 사본에 쓰면 원본과 어긋난다.
    const key = pathKey(file), owner = owners.get(key);
    if (!writable || owner) {
      tier1.push({ host, file, written: false });
      notes.push(`${host} 지시 파일은 건너뜀: ${owner ? `${owner} 와 같은 파일입니다` : "링크를 따라가면 계정별 사본입니다"}(${file})`);
      continue;
    }
    owners.set(key, host);
    try {
      const before = readInstructionFile(file), isCurrent = fileGuard(file, before?.sha256 ?? null), prev = before?.text ?? "";
      if (!hosts.includes(host) && !before?.segments.some(segment => segment.kind === "owned" || isGrokAgent(segment))) continue;
      const unreadable = before?.issues.filter((issue) => issue.reason === "invalid-utf8") ?? [];
      if (unreadable.length) throw new BrokenMarkerError(unreadable, file);
      let inherited = false;
      if (host === "grok" && claude?.writable && !claudeCompatOff(compatConfig) && key !== pathKey(claude.file)) {
        const doc = hosts.includes("claude") ? null : readInstructionFile(claude.file);
        inherited = hosts.includes("claude") || (doc && !doc.issues.length &&
          BLOCKS.every(block => doc.segments.some(segment => segment.kind === "owned" && segment.id === block.id)));
      }
      const cleaned = inherited || before?.segments.some(isGrokAgent) ? removeCommonBlocks(prev) : prev;
      const next = inherited
        ? upsertOwned(cleaned, grokAgent, host, null, { journal })
        : upsertCommonBlocks(upsertPrinciplesBlock(cleaned), host, { pruneHeadings, home, env, journal });
      const written = next !== prev;
      if (written) checkWriteTarget(file);
      if (written && !dry) pending.push({ host, file, before, next, isCurrent });
      tier1.push({ host, file, written, created: !before && written && !dry });
      if (written) notes.push(`${host} 핵심 원칙 블록 ${prev === "" ? "생성" : "갱신"}: ${file}`);
      const legacy = parseInstructionSegments(next).segments.filter(isLegacySection).length;
      if (legacy) notes.push(`${host}: 예전 공통 규칙의 절 ${legacy}곳은 직접 더한 내용이 있어 남겼습니다. 정리하려면 dotskills doctor --instructions 로 확인하십시오`);
      if (pruneProjectRules) {
        const near = pruneHeadings.filter(h => parseInstructionSegments(prev).segments.some(s => s.kind === "manual" && s.heading?.startsWith(`${h} (`)));
        if (near.length) notes.push(`${host}: projectRuleHeadings 의 제목 ${near.length}개는 파일의 제목과 정확히 같지 않아 남겼습니다. 괄호 설명까지 그대로 적으십시오`);
        const moved = pruneHeadings.filter(h => removeHeadingSection(prev, h) !== prev);
        if (moved.length) notes.push(`${host}: 프로젝트 전용 규칙 ${moved.length}개를 전역에서 흡수함 — 해당 프로젝트 루트(예: 프로젝트의 CLAUDE.md·.dotskills)로 이관하십시오: ${moved.map(h => h.replace(/^#\s*/, "").split(" (")[0]).join(", ")}`);
      }
    } catch (e) {
      ok = false;
      tier1.push({ host, file, written: false });
      notes.push(`오류: ${host} 글로벌 지시문 블록 삽입 실패(${file}): ${e?.message || e}`);
    }
  }

  const abort = () => ({ ok: false, notes, tier1: tier1.map(item => ({ ...item, written: false })),
    skill: { ok: false, notes: [], targets: [] }, web: { file: "", written: false } });
  if (!ok) return abort();
  const applied = [];
  try {
    for (const { file, before, host, next, isCurrent } of pending) {
      if (before) backupBytes(backupDir, host + "-" + path.basename(file), before.bytes);
      if (!writeTextAtomic(file, next, isCurrent)) throw new Error("Concurrent instruction edit: " + file);
      applied.push({ file, before, current: fileGuard(file, sha256(next)) });
    }
  } catch (error) {
    notes.push(error.message);
    for (const { file, before, current } of applied.reverse()) {
      try {
        if (!current()) throw new Error("Concurrent edit, check backup: " + backupDir);
        if (!before) fs.unlinkSync(file);
        else if (!writeTextAtomic(file, before.text, current)) throw new Error("Concurrent edit, check backup: " + backupDir);
      } catch (rollback) { notes.push(rollback.message); }
    }
    return abort();
  }
  // ---- 2층: 온디맨드 스킬과 업무일지 명령 배치 ----
  const journalHosts = hosts.filter(host => host !== "claude");
  if (journal && journalHosts.length) {
    const placed = installStandaloneSkill({ root, home, env, dry, hosts: journalHosts, isOwned,
      skillName: "project-journal", source: path.join(root, "plugins", "project-journal") });
    if (!placed.ok) ok = false;
    notes.push(...placed.notes);
  }
  const skill = installStandaloneSkill({ skillName: SKILL_NAME, root, home, env, dry, hosts, isOwned });
  if (!skill.ok) ok = false;
  for (const line of skill.notes) notes.push(line);

  // ---- 웹 복붙본: ~/.dotskills/MASTER_PROMPT.md 에 영문 정본 단일 파일 동기화 ----
  const webFile = path.join(dotHome, "MASTER_PROMPT.md");
  let webWritten = false;
  try {
    const body = fs.readFileSync(protocol, "utf8");
    const prev = fs.existsSync(webFile) ? fs.readFileSync(webFile, "utf8") : null;
    if (prev !== body) {
      webWritten = true;
      if (!dry) {
        writeTextAtomic(webFile, body);
      }
      notes.push(`웹 복붙본 ${prev === null ? "생성" : "갱신"}: ${webFile}`);
    }
  } catch (e) {
    ok = false;
    notes.push(`오류: 웹 복붙본 동기화 실패(${webFile}): ${e?.message || e}`);
  }

  if (!notes.length) notes.push(`${SKILL_NAME}: 1층·2층·웹 복붙본 모두 최신(변경 없음)`);
  return { ok, notes, tier1, skill, web: { file: webFile, written: webWritten } };
}
