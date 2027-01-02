/**
 * instruction-findings — 전역 지시 파일의 중복·충돌·고아·손상을 찾는다. 읽기만 하고 아무것도 쓰지 않는다.
 *
 * 뜻을 읽어야 아는 모순은 찾지 않는다. 오탐이 쌓이면 화면 전체를 믿지 않게 된다.
 * fix: auto(dotskills 블록이라 기본 계획에 듦) · select(사용자나 남의 글이라 --only 로 골라야만 고침)
 *      · manual(사람이 정할 일) · blocked(손상된 마커부터 고쳐야 함)
 */
import fs from "node:fs";
import path from "node:path";
import { pathKey } from "../dotskills-config.mjs";
import { t } from "./cli-i18n.mjs";
import { codexHomes, uniqueDirs } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHome } from "./hook-files.mjs";
import { BLOCKS, firstEol, HOST_AGENT, instructionSources, parseInstructionSegments, readInstructionFile, renderBlock, resolveReads } from "./host-instructions.mjs";
import { isGrokAgent, isLegacySection } from "./master-prompt-install.mjs";
import { hostSkillRoots, RETIRED_PLUGINS } from "./registry.mjs";

const BLOAT_RATIO = 0.6;
/** 규칙과 심각도. 적은 순서가 같은 심각도 안에서 보이는 순서다. */
const RULES = {
  "missing-inheritance": "fail",
  "broken-marker": "fail",
  "dup-effective": "warn",
  "conflict-agent": "warn",
  "conflict-priority": "warn",
  "claim-missing-hook": "warn",
  "mirror-drift": "warn",
  "stale-block": "warn",
  bloat: "warn",
  "orphan-plugin": "info",
  "legacy-section": "info",
  "dup-topic": "info",
  "orphan-skill": "info",
  "dup-section": "info",
};
const RANK = ["fail", "warn", "info"];

const childrenOf = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const textOf = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };
const bodyOf = (segment) => segment.raw.slice(segment.heading?.length ?? 0).trim();
/** 코드 울타리를 뺀 본문. */
const proseOf = (segment) => segment.prose.slice(segment.heading?.length ?? 0);
const normalize = (raw) => raw.replace(/\r\n/g, "\n").split("\n").map((line) => line.trimEnd()).join("\n").trim();
const topicOf = (heading) => heading.normalize("NFKC").replace(/^#+/, "").replace(/\([^)]*\)/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
const groupBy = (items, keyOf) => { const groups = new Map(); for (const item of items) { const key = keyOf(item); groups.set(key, [...groups.get(key) ?? [], item]); } return groups; };
/** 백틱으로 감싼 첫 낱말들. 명령과 스킬 이름이 여기에 적힌다. */
const quoted = (text) => [...text.matchAll(/`\/?([a-z0-9][a-z0-9-]*)(?=[`\s])/g)].map((match) => match[1]);

/** 그 호스트에 등록된 훅의 글. 이름이 들어 있는지만 본다. */
function hookText(host, { home, env }) {
  const grokHooks = path.join(grokHome({ home, env }), "hooks"), openCode = path.join(home, ".config", "opencode");
  const files = {
    claude: [path.join(home, ".claude", "settings.json")],
    codex: codexHomes({ home, env }).map((dir) => path.join(dir, "hooks.json")),
    antigravity: discoverAgyConfigDirs({ home, env }).map((dir) => path.join(dir, "hooks.json")),
    opencode: [path.join(openCode, "opencode.json")],
    grok: childrenOf(grokHooks).filter((name) => name.endsWith(".json")).map((name) => path.join(grokHooks, name)),
  }[host];
  const folders = host === "opencode" ? ["plugin", "plugins"].flatMap((name) => childrenOf(path.join(openCode, name))) : [];
  return [...files.map(textOf), ...folders].join("\n");
}

function skillFinder({ home, env }) {
  const roots = hostSkillRoots({ home, env }), archives = [".claude", ".codex"].map((host) => path.join(home, host, "skills-archive"));
  const isIn = (dirs, name) => dirs.some((dir) => fs.existsSync(path.join(dir, name)));
  return {
    isActive: (host, name) => isIn(roots[host].flatMap((dir) => [dir, path.join(dir, ".system")]), name),
    isArchived: (name) => isIn(archives, name),
  };
}

/** 한 번 읽은 파일은 다시 읽지 않는다. 읽지 못한 파일은 손상된 것으로 다뤄 고치지 않는다. */
function reader() {
  const docs = new Map();
  return (file) => {
    if (!docs.has(file)) {
      let doc;
      try { doc = readInstructionFile(file); } catch (error) {
        doc = { bytes: Buffer.alloc(0), text: "", sha256: null, ...parseInstructionSegments(""), issues: [{ reason: "unreadable", marker: error.code ?? "-", line: 1 }] };
      }
      docs.set(file, doc);
    }
    return docs.get(file);
  };
}

/**
 * 다섯 호스트의 지시 파일을 읽고 찾은 것을 위험 순으로 돌려준다.
 * finding.edits 는 [조각, 새 글 또는 빈 글] 의 배열이고 fix 가 manual 이 아닌 것에만 있다.
 */
export function inspectInstructions({ home, env }) {
  const sources = instructionSources({ home, env }), read = reader(), reads = resolveReads(sources, read), skills = skillFinder({ home, env });
  // 링크로 여러 호스트가 함께 쓰는 파일은 한 번만 본다. 지금 쓰이는 override 도 보되 고치지는 않는다.
  const overrides = reads.map((item) => item.overriddenBy).filter((file) => file && reads.some((item) => item.effectiveFiles.includes(file)));
  const files = uniqueDirs([...sources.filter((source) => source.role === "source").map((source) => source.file), ...overrides]).filter((file) => read(file));
  const targets = files.map((file) => ({ file, host: sources.find((source) => source.file === file || source.overriddenBy === file).host, doc: read(file) }));
  const writable = new Set(sources.filter((source) => source.writable).map((source) => source.file));
  const found = [];
  const add = (rule, hosts, message, { file, segments = [], lines = segments.map((segment) => segment.line), edits: wanted } = {}) => {
    const edits = writable.has(file) ? wanted : undefined;
    const isOurs = edits?.every(([segment]) => segment.kind === "owned" || segment.kind === "retired");
    found.push({ rule, status: RULES[rule], hosts, message, file, lines, edits, fix: !edits ? "manual" : read(file).issues.length ? "blocked" : isOurs ? "auto" : "select" });
  };
  const removal = (segments) => segments.map((segment) => [segment, ""]);

  for (const { host, effectiveFiles, directFiles, limitBytes } of reads) {
    const docs = effectiveFiles.map(read);
    if (host === "grok" && docs.some(doc => doc.segments.some(isGrokAgent)) &&
        !BLOCKS.every(({ id }) => docs.some(doc => doc.segments.some(segment => segment.kind === "owned" && segment.id === id)))) {
      add("missing-inheritance", [host], "Grok is missing inherited Claude rules. Reinstall master-prompt for Grok.");
    }
    const twice = BLOCKS.filter(({ id }) => docs.filter((doc) => doc.segments.some((segment) => segment.kind === "owned" && segment.id === id)).length > 1);
    if (twice.length) add("dup-effective", [host], t("finding.dupEffective", { count: twice.length }));
    const agents = new Set(docs.flatMap((doc) => [...doc.segments.map((segment) => segment.prose).join("").matchAll(/worklog\.mjs[^\n]*?--agent\s+([\w-]+)/g)].map((match) => match[1])));
    if (agents.size > 1) add("conflict-agent", [host], t("finding.conflictAgent", { count: agents.size }));
    const [own] = effectiveFiles.filter((file) => directFiles.includes(file));
    const ratio = own && limitBytes ? read(own).bytes.length / limitBytes : 0;
    if (ratio >= BLOAT_RATIO) add("bloat", [host], t("finding.bloat", { percent: Math.round(ratio * 100) }), { file: own });
  }

  for (const { file, of } of sources.filter((source) => source.role === "mirror")) {
    if (read(file) && read(file).sha256 !== read(of)?.sha256) add("mirror-drift", ["codex"], t("finding.mirrorDrift"), { file });
  }

  for (const { file, host, doc } of targets) {
    const { segments, issues, eol } = doc, loose = segments.filter((segment) => segment.kind === "manual" || segment.kind === "foreign");
    // 고치는 것은 파일마다 한 번이지만, 손상은 그 파일을 읽는 모든 호스트의 일이다.
    const readers = reads.filter((item) => item.effectiveFiles.some((target) => pathKey(target) === pathKey(file))).map((item) => item.host);
    if (issues.length) add("broken-marker", [...new Set([host, ...readers])], t("finding.brokenMarker", { count: issues.length, reason: issues[0].reason, line: issues[0].line }), { file, lines: issues.map((issue) => issue.line) });

    const claims = segments.filter((segment) => segment.kind === "foreign" && /다른 모든 (?:지시|규칙)|보다 (?:항상 )?우선|최우선|overrides? (?:all|any)\b|(?:highest|top) priority|takes? (?:precedence|priority) over/i.test(segment.prose));
    if (claims.length) add("conflict-priority", [host], t("finding.conflictPriority", { count: claims.length }), { file, segments: claims });

    const hooks = hookText(host, { home, env });
    const missing = loose.filter((segment) => [...segment.prose.matchAll(/강제 훅\s*\(\s*`?([\w.-]+)`?\s*\)/g)].some((match) => !hooks.includes(match[1])));
    if (missing.length) add("claim-missing-hook", [host], t("finding.claimMissingHook", { count: missing.length }), { file, segments: missing });

    const stale = segments.flatMap((segment) => {
      if (segment.kind !== "owned" || segment.duplicate) return [];
      const tail = /(?:\r?\n)?$/.exec(segment.raw)[0];
      const block = BLOCKS.find(({ id }) => id === segment.id);
      const journal = segment.raw.includes("worklog.mjs") || !segment.raw.includes("JOURNAL.md");
      const fresh = renderBlock(segment.id, block.body(host, { home, env, journal }), firstEol(segment.raw) || eol) + tail;
      return fresh === segment.raw ? [] : [[segment, fresh]];
    });
    if (stale.length) add("stale-block", [host], t("finding.staleBlock", { count: stale.length }), { file, segments: stale.map(([segment]) => segment), edits: stale });
    const retired = segments.filter((segment) => segment.kind === "retired");
    if (retired.length) add("stale-block", [host], t("finding.retiredBlock", { count: retired.length }), { file, segments: retired, edits: removal(retired) });

    // 제목이 도구 이름을 내걸고 본문이 그 명령을 안내할 때만 절 전체를 그 도구의 것으로 본다.
    const gone = [...RETIRED_PLUGINS].filter((name) => !skills.isActive(host, name));
    const guides = loose.filter((segment) => quoted(segment.prose).some((name) => gone.includes(name)));
    const whole = guides.filter((segment) => segment.heading && quoted(proseOf(segment)).some((name) => gone.includes(name) && new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "i").test(segment.heading)));
    const partial = guides.filter((segment) => !whole.includes(segment));
    if (whole.length) add("orphan-plugin", [host], t("finding.orphanWhole", { count: whole.length }), { file, segments: whole, edits: removal(whole) });
    if (partial.length) add("orphan-plugin", [host], t("finding.orphanPartial", { count: partial.length }), { file, segments: partial });

    const dead = new Map(loose.flatMap((segment) => {
      const named = new Set([...segment.prose.matchAll(/`\/?([a-z0-9][a-z0-9-]*)`\s*(?:skill\b|스킬)/gi)].map((match) => match[1]));
      return quoted(segment.prose).filter((name) => !skills.isActive(host, name) && (skills.isArchived(name) || named.has(name))).map((name) => [name, segment.line]);
    }));
    if (dead.size) add("orphan-skill", [host], t("finding.orphanSkill", { count: dead.size }), { file, lines: [...new Set(dead.values())].sort((a, b) => a - b) });

    const legacy = segments.filter(isLegacySection);
    if (legacy.length) add("legacy-section", [host], t("finding.legacySection", { count: legacy.length }), { file, segments: legacy, edits: removal(legacy) });

    const topics = [...groupBy(segments.filter((segment) => segment.heading && topicOf(segment.heading)), (segment) => topicOf(segment.heading)).values()].filter((group) => group.length > 1);
    const same = (group) => new Set(group.map((segment) => normalize(segment.raw))).size === 1;
    const copies = topics.filter(same).flatMap((group) => group.slice(1)), variants = topics.filter((group) => !same(group));
    if (copies.length) add("dup-topic", [host], t("finding.dupTopic", { count: copies.length }), { file, segments: copies, edits: removal(copies) });
    if (variants.length) add("dup-topic", [host], t("finding.topicVariants", { count: variants.length }), { file, segments: variants.flat() });
  }

  const sections = targets.flatMap(({ host, doc }) => doc.segments.filter((segment) => segment.heading && bodyOf(segment)).map((segment) => ({ host, key: normalize(segment.raw) })));
  const shared = [...groupBy(sections, (item) => item.key).values()].map((group) => [...new Set(group.map((item) => item.host))]).filter((hosts) => hosts.length > 1);
  for (const group of groupBy(shared, (hosts) => hosts.join()).values()) add("dup-section", group[0], t("finding.dupSection", { count: group.length }));

  const order = Object.keys(RULES);
  found.sort((a, b) => RANK.indexOf(a.status) - RANK.indexOf(b.status) || order.indexOf(a.rule) - order.indexOf(b.rule));
  return { sources, reads, read, findings: found.map((finding, index) => ({ id: `R${index + 1}`, ...finding })), nameOf: (host) => HOST_AGENT[host] };
}
