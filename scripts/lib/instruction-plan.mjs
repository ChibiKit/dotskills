/**
 * instruction-plan — 고른 항목만 고치는 계획을 만들고, 백업한 뒤 적용하고, 되돌린다.
 *
 * 계획 해시는 대상 파일과 그 실제 경로·원본·고른 ID·결과를 모두 담는다. 기록에도 실제 경로를 적어, 링크가 다른 곳을 가리키게 되면 쓰지 않는다. 본 계획과 지금 계획이 다르면 아무것도 쓰지 않는다.
 * 쓸 수 있는 것은 writable 인 파일뿐이다. 계정별 사본과 Orca 의 파일은 링크를 거쳐서도 계획에 들어오지 못한다.
 * 적용·자동 되돌리기·복원 모두 바꿔 넣기 직전에 해시를 다시 본다. 다른 프로그램이 고친 글은 덮지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { pathKey, writeJsonAtomic } from "../dotskills-config.mjs";
import { t } from "./cli-i18n.mjs";
import { uniqueDirs } from "./codex-homes.mjs";
import { writeTextAtomic } from "./hook-files.mjs";
import { backupBytes, BrokenMarkerError, fileGuard, hasHash, instructionSources, instructionStateDir, joinSegments, parseInstructionSegments, readInstructionFile, sha256, stateId } from "./host-instructions.mjs";

const fail = (code, message) => Object.assign(new Error(message), { code });
const stale = (why) => fail("PLAN_STALE", t("plan.stale", { why }));
/** 고칠 수 있는 파일들. 두 호스트가 같은 파일을 쓰면 한 번만 센다. */
const writableFiles = (sources) => uniqueDirs(sources.filter((source) => source.writable).map((source) => source.file));

/**
 * @param only 고를 ID 들. null 이면 dotskills 블록의 정리(fix 가 auto)만. 사용자가 쓴 절은 골라야만 들어간다
 * @returns {{only:string[], hash:string|null, files:{file:string, real:string, before:object, after:string, afterSha256:string, selected:object[], ids:string[], isOriginal:()=>boolean, isApplied:()=>boolean}[]}}
 */
export function buildPlan({ findings, sources, read }, only = null) {
  const wanted = only ? [...new Set(only)] : findings.filter((finding) => finding.fix === "auto").map((finding) => finding.id);
  const chosen = findings.filter((finding) => wanted.includes(finding.id));
  const unknown = wanted.filter((id) => !chosen.some((finding) => finding.id === id));
  if (unknown.length) throw fail("BAD_SELECTION", t("plan.noSuchId", { ids: unknown.join(", ") }));
  const blocked = chosen.find((finding) => finding.fix === "blocked" || finding.rule === "broken-marker");
  if (blocked) throw new BrokenMarkerError(read(blocked.file).issues, blocked.file);
  const manual = chosen.filter((finding) => finding.fix === "manual").map((finding) => finding.id);
  if (manual.length) throw fail("BAD_SELECTION", t("plan.manual", { ids: manual.join(", ") }));

  const files = writableFiles(sources).flatMap((file) => {
    const mine = chosen.filter((finding) => finding.file === file);
    if (!mine.length) return [];
    const before = read(file), edits = new Map(mine.flatMap((finding) => finding.edits));
    const after = joinSegments({ bom: before.bom, segments: before.segments.map((segment) => (edits.has(segment) ? { raw: edits.get(segment) } : segment)) });
    const afterSha256 = sha256(after), real = pathKey(file);
    return [{ file, real, before, after, afterSha256, selected: [...edits.keys()], ids: mine.map((finding) => finding.id), isOriginal: fileGuard(file, before.sha256, real), isApplied: fileGuard(file, afterSha256, real) }];
  });
  const ids = chosen.map((finding) => finding.id);
  return { only: ids, files, hash: files.length ? sha256(JSON.stringify({ version: 1, only: ids, files: files.map((item) => [item.file, item.real, item.before.sha256, item.afterSha256]) })) : null };
}

/** 고르지 않은 조각이 바이트 그대로인지 다시 읽어 확인한다. 바꿔 넣은 블록은 이름으로 찾아 뺀다. */
function verifyWritten({ file, before, afterSha256, selected }) {
  const written = readInstructionFile(file), replaced = new Set(selected.filter((segment) => segment.kind === "owned").map((segment) => segment.id));
  const kept = joinSegments({ bom: before.bom, segments: before.segments.filter((segment) => !selected.includes(segment)) });
  const left = written && joinSegments({ bom: written.bom, segments: written.segments.filter((segment) => !(segment.kind === "owned" && replaced.has(segment.id))) });
  if (left !== kept || written.sha256 !== afterSha256) throw new Error(t("plan.verify"));
}

/** 우리가 쓴 그대로인 파일만 원본으로 되돌린다. 그사이 바뀌었거나 되돌리지 못한 파일의 경로를 돌려준다. */
function undo(items) {
  return items.toReversed().filter((item) => {
    try { return !item.isOriginal() && !writeTextAtomic(item.file, item.before.bytes, item.isApplied); } catch { return true; }
  }).map((item) => item.file);
}

/**
 * 계획을 적용한다. 백업과 기록을 먼저 쓰고 다시 읽어 확인한 뒤에만 지시 파일을 바꾼다. 도중에 어긋나면 쓴 것을 되돌리되, 그사이 바뀐 파일은 그대로 두고 알린다.
 * @param expected 사용자가 본 계획의 해시
 */
export function applyPlan(plan, { expected, dotHome, now = new Date(), write = writeTextAtomic }) {
  if (!plan.hash || plan.hash !== expected) throw stale(t("plan.differs"));
  const id = stateId(now), dir = instructionStateDir(dotHome, id);
  if (fs.existsSync(dir)) throw new Error(t("plan.recordExists", { id }));
  const files = plan.files.map((item, index) => ({ file: item.file, realPath: item.real, backupFile: `${index}-${path.basename(item.file)}`, beforeSha256: item.before.sha256, afterSha256: item.afterSha256 }));
  plan.files.forEach((item, index) => backupBytes(dir, files[index].backupFile, item.before.bytes));
  writeJsonAtomic(path.join(dir, "journal.json"), { id, createdAt: now.toISOString(), planHash: plan.hash, only: plan.only, files });
  const written = [];
  try {
    for (const item of plan.files) {
      if (!write(item.file, item.after, item.isOriginal)) throw stale(t("plan.fileChanged"));
      written.push(item);
      verifyWritten(item);
    }
  } catch (error) {
    const kept = undo(written);
    if (kept.length) throw fail("PRESERVED_MODIFIED", t("plan.preserved", { files: kept.join(", "), dir }));
    if (error.code === "PLAN_STALE") throw error;
    throw new Error(t("plan.undone", { reason: error.message }));
  }
  return { id, files };
}

/**
 * 적용 한 번을 되돌린다. 적용 뒤 사용자가 고치거나 지운 파일과, 실제 경로가 기록과 다른 파일은 건드리지 않는다.
 * @returns {{file:string, status:"restored"|"unchanged"|"preserved-modified"|"preserved-relinked"|"preserved-unmanaged"}[]}
 */
export function restorePlan(id, { dotHome, home, env }) {
  const dir = instructionStateDir(dotHome, id), file = path.join(dir, "journal.json");
  if (!/^[0-9TZ-]+$/.test(id) || !fs.existsSync(file)) throw new Error(t("plan.noRecord", { id }));
  const writable = new Set(writableFiles(instructionSources({ home, env })).map(pathKey));
  const items = JSON.parse(fs.readFileSync(file, "utf8")).files.map((item) => ({ ...item, bytes: fs.readFileSync(path.join(dir, path.basename(item.backupFile))) }));
  // 하나라도 백업이 상했으면 일부만 되돌리지 않는다.
  for (const item of items) if (sha256(item.bytes) !== item.beforeSha256) throw new Error(t("plan.badBackup", { file: item.backupFile }));
  return items.map(({ file: target, realPath, bytes, beforeSha256, afterSha256 }) => {
    const isApplied = fileGuard(target, afterSha256, realPath);
    const status = !writable.has(pathKey(target)) ? "preserved-unmanaged"
      : pathKey(target) !== realPath ? "preserved-relinked"
      : hasHash(target, beforeSha256) ? "unchanged"
      : writeTextAtomic(target, bytes, isApplied) ? "restored"
      : "preserved-modified";
    return { file: target, status };
  });
}
