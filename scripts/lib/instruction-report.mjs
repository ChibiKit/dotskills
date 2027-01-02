/**
 * instruction-report — 지시 파일 진단과 계획을 화면과 JSON 으로 적는다.
 * 지시문의 본문과 제목은 적지 않는다. 규칙·바이트·줄 번호만 적고 홈 경로는 ~ 로 줄인다.
 */
import fs from "node:fs";
import { t } from "./cli-i18n.mjs";
import { BLOCKS } from "./host-instructions.mjs";
import { buildPlan } from "./instruction-plan.mjs";

const WIDTH = 100, SHOWN = 6;

/** 글 속의 홈 경로를 ~ 로 바꾼다. 실제 경로로 풀린 표기와 구분자가 다른 표기도 찾는다. */
export function maskHome(text, home) {
  let real = home;
  try { real = fs.realpathSync.native(home); } catch { /* 없는 홈은 적힌 표기만 본다. */ }
  const spellings = [...new Set([home, real])].flatMap((dir) => [dir, dir.replaceAll("\\", "/"), dir.replaceAll("\\", "\\\\")]).sort((a, b) => b.length - a.length);
  const rule = new RegExp(`(?:${spellings.map((dir) => dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w-])`, process.platform === "win32" ? "gi" : "g");
  return String(text).replace(rule, "~");
}
const showPath = (file, home) => maskHome(file, home).replaceAll("\\", "/");

const isWide = (char) => /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(char);
/** 터미널에서 차지하는 칸 수. 한글은 두 칸이다. */
export const columns = (text) => [...text].reduce((sum, char) => sum + (isWide(char) ? 2 : 1), 0);
const pad = (text, width) => text + " ".repeat(Math.max(0, width - columns(text)));
function clip(text, width) {
  if (columns(text) <= width) return text;
  let out = "";
  for (const char of text) { if (columns(out + char) > width - 1) break; out += char; }
  return `${out}…`;
}
const size = (bytes) => (bytes < 1000 ? `${bytes}B` : `${(bytes / 1000).toFixed(1)}KB`);
const byteLength = (text) => Buffer.byteLength(text, "utf8");
const savedBytes = (finding) => (finding.edits ?? []).reduce((sum, [segment, next]) => sum + byteLength(segment.raw) - byteLength(next), 0);
const change = (saved) => (saved < 0 ? `+${size(-saved)}` : `-${size(saved)}`);
const worst = (findings) => ["fail", "warn"].find((status) => findings.some((finding) => finding.status === status)) ?? "ok";

/** doctor --json 의 instructions 값. */
export function instructionReport(state, { home }) {
  const { reads, read, findings, sources, nameOf } = state, sum = (files) => files.reduce((total, file) => total + read(file).bytes.length, 0);
  const hosts = reads.map(({ host, directFiles, effectiveFiles, limitBytes = null }) => {
    const segments = directFiles.flatMap((file) => read(file).segments), count = (kind) => segments.filter((segment) => segment.kind === kind).length;
    const blocks = effectiveFiles.flatMap((file) => read(file).segments).filter((segment) => segment.kind === "owned").map((segment) => segment.id);
    const mirrors = sources.filter((source) => source.role === "mirror" && source.host === host).map((source) => source.file);
    return {
      host: nameOf(host), directBytes: sum(directFiles), effectiveBytes: sum(effectiveFiles), limitBytes,
      blocks: new Set(blocks).size, repeated: Math.max(0, ...BLOCKS.map(({ id }) => blocks.filter((item) => item === id).length)),
      foreign: count("foreign"), manual: segments.filter((segment) => segment.kind === "manual" && segment.heading).length,
      status: worst(findings.filter((finding) => finding.hosts.includes(host))),
      files: [...new Set([...directFiles, ...effectiveFiles])].map((file) => ({ path: showPath(file, home), role: "source", bytes: read(file).bytes.length, effective: effectiveFiles.includes(file) }))
        .concat(mirrors.map((file) => ({ path: showPath(file, home), role: "mirror", bytes: read(file)?.bytes.length ?? 0, effective: false }))),
    };
  });
  return {
    version: 1,
    hosts,
    findings: findings.map((finding) => ({
      id: finding.id, rule: finding.rule, status: finding.status, hosts: finding.hosts.map(nameOf), fix: finding.fix, message: finding.message,
      ...(finding.file && { file: showPath(finding.file, home) }), ...(finding.lines.length && { lines: finding.lines }), ...(finding.edits && { savedBytes: savedBytes(finding) }),
    })),
    planHash: buildPlan(state).hash,
  };
}

/** 플래그 없는 doctor 에 더할 한 줄. 손상된 마커만 실패로 친다. */
export function summaryCheck({ findings }) {
  const status = worst(findings), count = (name) => findings.filter((finding) => finding.status === name).length;
  return [status, "instructions", findings.length ? t("view.summary", { fail: count("fail"), warn: count("warn"), info: count("info") }) : t("view.clean")];
}

/** 한 화면(24줄, 100칸) 안에 드는 표와 추천. */
export function describeReport({ hosts, findings }) {
  const row = (...cells) => cells.map((cell, index) => pad(String(cell), [11, 6, 9, 9, 6, 11, 6, 6, 4][index])).join("").trimEnd();
  const advice = { auto: ({ savedBytes: saved }) => t("view.canClean", { size: change(saved) }), select: ({ savedBytes: saved }) => t("view.canSelect", { size: change(saved) }), manual: () => t("view.manual"), blocked: () => t("view.blocked") };
  const lines = [row(t("view.host"), t("view.files"), t("view.direct"), t("view.effective"), t("view.limit"), "dotskills", t("view.foreign"), t("view.own"), t("view.status"))];
  for (const host of hosts) {
    lines.push(row(host.host, host.files.length, size(host.directBytes), size(host.effectiveBytes), host.limitBytes ? `${Math.round(host.effectiveBytes / host.limitBytes * 100)}%` : "-",
      `${host.blocks}/${BLOCKS.length}${host.repeated > 1 ? ` (x${host.repeated})` : ""}`, host.foreign, host.manual, host.status));
  }
  lines.push("", findings.length ? t("view.advice") : t("view.nothing"));
  for (const finding of findings.slice(0, SHOWN)) {
    lines.push(clip(`${pad(finding.id, 4)}${pad(finding.status, 5)}${pad(`${pad(finding.hosts.join(","), 10)} ${finding.message}`, 65)}  ${advice[finding.fix](finding)}`, WIDTH));
  }
  const auto = findings.find((finding) => ["auto", "select"].includes(finding.fix)), rest = findings.length - SHOWN;
  if (findings.length) lines.push((rest > 0 ? t("view.more", { count: rest }) : "") + t("view.seeJson") + (auto ? t("view.preview", { id: auto.id }) : ""));
  return lines;
}

/** 고치는 구간마다 한 줄. 여러 항목이 같은 구간을 고치면 ID 를 함께 적어, 줄의 합이 실제로 줄어드는 양과 같다. */
function editRows(findings) {
  const rows = new Map();
  for (const finding of findings) for (const [segment, next] of finding.edits) rows.set(segment, { next, by: [...rows.get(segment)?.by ?? [], finding] });
  return [...rows].map(([segment, { next, by }]) => {
    const last = segment.line + segment.raw.replace(/\r?\n$/, "").split("\n").length - 1, join = (key) => by.map((finding) => finding[key]).join(",");
    return `  ${pad(join("id"), 3)} ${t(next ? "view.replace" : "view.remove")}  L${segment.line}-${last}  ${change(byteLength(segment.raw) - byteLength(next))}  ${join("rule")}`;
  });
}

/** 계획의 파일별 요약. */
export function describePlan(plan, { findings }, { home }) {
  const rest = findings.filter((finding) => finding.fix === "select" && !plan.only.includes(finding.id)).map((finding) => finding.id);
  const more = rest.length ? [t("view.onlySelected", { ids: rest.join(", ") })] : [];
  if (!plan.files.length) return more.length ? more : [t("view.noCandidates")];
  const lines = plan.files.flatMap(({ file, before, after, ids }) => [
    `${showPath(file, home)}  ${size(before.bytes.length)} → ${size(byteLength(after))} (${change(before.bytes.length - byteLength(after))})`,
    ...editRows(findings.filter((finding) => ids.includes(finding.id))),
  ]);
  return [...lines, ...more, "", t("view.hash", { hash: plan.hash })];
}
