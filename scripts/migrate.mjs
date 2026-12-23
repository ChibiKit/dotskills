/**
 * migrate — 옛 판이 목록과 이름 규칙으로 지키던 것을 보호 마커와 설정 파일로 옮긴다.
 *
 *   buildPlan   이 PC 를 읽기만 해서 무엇을 만들지 정한다(--dry-run 은 여기까지다).
 *   applyPlan   저널에 먼저 적고, 백업한 뒤, 하나씩 쓴다. 끝에 옛 보호 폴더가 새 판정에서도 보호되는지 확인한다.
 *   rollback    저널을 거꾸로 되돌린다. 그 뒤 사용자가 고친 파일은 해시가 달라 건드리지 않는다.
 *
 * 옛 이름 규칙(state/local.json)은 마커보다 먼저 심고 되돌리지 않는다. 새 엔진은 이 파일에서만 규칙을 읽으므로 없으면 보호가 약해진다.
 * 마커가 git status 에 나타나지 않도록 저장소의 info/exclude 에도 적는다. 커밋할 파일은 바꾸지 않는다.
 *
 * 옛 목록(tmp-clean.json, state/local.json)은 지우지 않는다. 두 판정의 합집합이 적용되므로 이관 중에 보호가 약해지지 않는다.
 * 결정 기록 DB 는 백업만 하고 되돌리지 않는다. 되돌리면 그 사이 쌓인 기록이 사라진다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dotskillsHome, loadLocalState, readUserConfig, validateConfig, writeJsonAtomic } from "./dotskills-config.mjs";
import { commonRepositoryRoot, DECLARATION_FILE, outerProtection, PROTECT_FILE, readDeclaration } from "./protect-marker.mjs";
import { planExcludes } from "./lib/git-exclude.mjs";
import { localStateSeed } from "./lib/local-defaults.mjs";
import { detectMachine, writeMachine } from "./lib/machine.mjs";
import { defaultScanRoots, isRemote, matchesSignature, readProtectRules, walkFolders } from "./lib/protect-discover.mjs";
import { loadRegistry, resolvePlugins } from "./lib/registry.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const key = (file) => { const full = path.resolve(file); return isWindows ? full.toLowerCase() : full; };
const inside = (child, parent) => { const rel = path.relative(key(parent), key(child)); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const isDirectory = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wildcard = (pattern) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "iu");

/**
 * 그 폴더에 마커를 쓸 권한이 있는지 아무것도 쓰지 않고 본다. 권한 말고 다른 오류는 쓸 때 드러나게 둔다.
 * Windows 의 access 는 ACL 을 보지 않으므로 폴더를 쓰기로 열어 본다.
 */
function canWriteIn(dir) {
  try {
    if (isWindows) fs.closeSync(fs.openSync(dir, "r+"));
    else fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
    return true;
  } catch (error) { return !["EPERM", "EACCES", "EROFS"].includes(error.code); }
}

/** 폴더에 더할 선언과 지금 상태. 이미 같은 보호가 있으면 already, 쓸 권한이 없으면 denied(옛 목록이 계속 보호한다). */
function markerItem(dir, kind, reason) {
  const own = readDeclaration(dir);
  const done = { protect: own.full, tmpclean: own.tmpclean, disposable: own.disposable }[kind];
  if (done) return { path: dir, kind, reason, status: "already" };
  if (kind === "disposable" && own.tmpclean) return { path: dir, kind, reason, status: "conflict" };
  if (!canWriteIn(dir)) return { path: dir, kind, reason, status: "denied" };
  return { path: dir, kind, reason, status: kind !== "protect" && fs.existsSync(path.join(dir, DECLARATION_FILE)) ? "merge" : "create" };
}

/** 정리 루트를 다른 PC 에서도 풀리는 표기로 바꾼다. 풀었을 때 엉뚱한 폴더까지 넓어지면 null. */
function portableRoot(dir, { home, env, repositories }) {
  const temp = env.TEMP || env.TMP || env.TMPDIR || os.tmpdir();
  const relative = (base) => path.relative(base, dir).replaceAll("\\", "/");
  for (const [name, base] of [["TEMP", temp], ["HOME", home]]) if (inside(dir, base)) return { path: `\${${name}}${relative(base) ? `/${relative(base)}` : ""}` };
  const near = repositories.filter((repo) => inside(dir, path.dirname(repo.path))).sort((a, b) => b.path.length - a.path.length);
  // 같은 저장소의 다른 사본이 있으면 상대 위치가 그 옆 폴더까지 가리킨다. 정리할 곳을 넓히지 않는다.
  const unique = near.find((repo) => repositories.filter((other) => other.rootCommit === repo.rootCommit).length === 1);
  return unique ? { gitRootCommit: unique.rootCommit, relative: relative(unique.path) || "." } : null;
}

function inspectData(dotHome, home) {
  const dir = path.join(dotHome, "decision-memory");
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const databases = names.filter((name) => name.endsWith(".db")).map((name) => path.join(dir, name));
  const orphans = names.filter((name) => /\.db-(?:wal|shm)$/.test(name) && !names.includes(name.replace(/-(?:wal|shm)$/, ""))).map((name) => path.join(dir, name));
  const worklog = path.join(dotHome, "worklog");
  return {
    databases, orphans,
    worklogs: fs.existsSync(worklog) ? fs.readdirSync(worklog).filter((name) => name.endsWith(".md")).map((name) => path.join(worklog, name)) : [],
    tierHome: isDirectory(path.join(home, ".dotskills-tier")) ? path.join(home, ".dotskills-tier") : null,
  };
}

/** 읽기 전용. 무엇을 만들고 바꿀지 정한다. */
export function buildPlan({ env = process.env, home = os.homedir(), root = ROOT, scanRoots, cwd = root } = {}) {
  const dotHome = dotskillsHome({ env, home });
  const roots = scanRoots ?? defaultScanRoots({ env, home });
  const machine = detectMachine({ env, home, cwd, discover: true, scanRoots: roots });
  const legacyFile = path.join(dotHome, "tmp-clean.json");
  const legacy = fs.existsSync(legacyFile) ? readJson(legacyFile) : {};
  const localSeed = localStateSeed({ root, env, home });
  const local = { ...loadLocalState({ env, home }), ...localSeed?.value };
  const { spec } = readProtectRules({ root, dotHome });
  const folders = [...walkFolders({ scanRoots: roots })];
  const markers = new Map(), covered = [], missing = [], notes = [];
  const add = (dir, kind, reason) => {
    const known = markers.get(key(dir));
    if (known && (known.kind === "protect" || known.kind === kind)) return;
    markers.set(key(dir), markerItem(dir, kind, reason));
  };
  /** 연결 워크트리는 공통 저장소 루트의 선언을 함께 쓰므로 따로 놓지 않는다. */
  const mainOf = (dir) => { try { return commonRepositoryRoot(dir); } catch { return null; } };

  // 1. 코드에 있던 이름 규칙: 두 정리기 모두에서 제외하던 것은 완전 보호로 옮긴다.
  for (const pattern of local.protectBoth) {
    const found = folders.filter((dir) => wildcard(pattern).test(path.basename(dir)));
    for (const dir of found) {
      const main = mainOf(dir);
      if (main) { covered.push({ path: dir, by: main }); add(main, "protect", `이름 규칙 ${pattern}`); }
      else add(dir, "protect", `이름 규칙 ${pattern}`);
    }
    if (!found.length) missing.push({ path: pattern, reason: "이름 규칙에 맞는 폴더가 없음" });
  }
  // 2. tmp-clean.json 의 보호 목록.
  const signatures = [], protect = Array.isArray(legacy.protect) ? legacy.protect : [];
  for (const dir of protect) {
    if (!isDirectory(dir)) { missing.push({ path: dir, reason: "tmp-clean.json 의 보호 폴더가 없음" }); continue; }
    const rule = (spec.folderSignatures ?? []).find((item) => item.markers?.length && matchesSignature(dir, item));
    if (rule) {
      if (!signatures.some((item) => same(item.signature, rule.markers))) signatures.push({ signature: rule.markers, paths: [] });
      signatures.find((item) => same(item.signature, rule.markers)).paths.push(dir);
    } else {
      const main = mainOf(dir);
      if (main && protect.some((other) => key(other) === key(main))) covered.push({ path: dir, by: main });
      else add(dir, "tmpclean", "tmp-clean.json 보호 목록");
    }
  }
  // 3. protect-targets.json 의 저장소(첫 커밋으로 찾는다).
  const commits = new Map((spec.gitRootCommits ?? []).map((rule) => [String(rule.rootCommit).toLowerCase(), rule]));
  for (const [commit, rule] of commits) {
    const found = machine.repositories.filter((repo) => repo.rootCommit.toLowerCase() === commit);
    found.forEach((repo) => add(repo.path, "tmpclean", `protect-targets.json 저장소 ${rule.name}`));
    if (!found.length) missing.push({ path: rule.name, reason: "protect-targets.json 의 저장소가 이 PC 에 없음" });
  }
  // 4. tmpclean 만 쓰던 이름 규칙. 이미 보호하는 폴더의 안쪽은 물려받는다.
  for (const pattern of local.protectTmpclean) {
    const found = folders.filter((dir) => wildcard(pattern).test(path.basename(dir)));
    for (const dir of found) {
      const parent = [...markers.values()].find((item) => item.kind !== "disposable" && key(item.path) !== key(dir) && inside(dir, item.path));
      if (parent) covered.push({ path: dir, by: parent.path });
      else add(dir, "tmpclean", `이름 규칙 ${pattern}`);
    }
    if (!found.length) missing.push({ path: pattern, reason: "이름 규칙에 맞는 폴더가 없음(옛 규칙은 state/local.json 에 남아 계속 보호)" });
  }

  // 5. 설정 파일.
  const before = readUserConfig({ env, home }), config = structuredClone(before);
  const append = (holder, name, item) => { holder[name] ??= []; if (!holder[name].some((have) => same(have, item))) holder[name].push(item); };
  for (const { signature } of signatures) append(config, "protectedPaths", { signature });
  const legacyRoots = (Array.isArray(legacy.roots) ? legacy.roots : []).map((item) => (typeof item === "string" ? { path: item } : item));
  for (const item of legacyRoots) {
    const dir = path.resolve(item.path);
    if (!isDirectory(dir)) { missing.push({ path: dir, reason: "tmp-clean.json 의 정리 루트가 없음" }); continue; }
    const locator = portableRoot(dir, { home, env, repositories: machine.repositories });
    if (!locator) { notes.push(`정리 루트를 옮길 수 있는 표기로 바꾸지 못해 tmp-clean.json 에 그대로 둡니다: ${dir}`); continue; }
    if (item.days !== undefined && item.days !== (legacy.days ?? 3)) { notes.push(`정리 루트의 보존 일수가 달라 tmp-clean.json 에 그대로 둡니다: ${dir} (${item.days}일)`); continue; }
    if (item.all) add(dir, "disposable", "tmp-clean.json 의 all 정리 루트");
    config.tmpClean ??= {};
    append(config.tmpClean, "extraRoots", { ...locator, ...(item.prefixes ? { prefixes: item.prefixes } : {}) });
  }
  if (Number.isInteger(legacy.days) && legacy.days >= 1 && config.tmpClean?.days === undefined) config.tmpClean = { ...config.tmpClean, days: legacy.days };
  const resolved = resolvePlugins({ registry: loadRegistry(root), config, home, env });
  for (const [name, item] of resolved) if (item.enabled && item.reason === "already installed" && item.plugin.default !== "on") config.enabledPlugins = { ...config.enabledPlugins, [name]: true };
  const errors = validateConfig(config);
  if (errors.length) throw new Error(`새 설정이 올바르지 않습니다: ${errors.join("; ")}`);

  const data = inspectData(dotHome, home);
  if (data.orphans.length) notes.push(`본 파일 없이 남은 DB 보조 파일입니다. 이관 전부터 있던 것이라 지우지 않습니다: ${data.orphans.join(", ")}`);
  const remote = scanRoots ? [] : machine.drives.filter(isRemote).map((drive) => drive.root);
  if (remote.length) notes.push(`네트워크·광학 드라이브는 훑지 않았습니다: ${remote.join(", ")}. 필요하면 DOTSKILLS_PROTECT_SCAN_ROOTS 로 지정하십시오`);
  if (data.tierHome) notes.push(`엔진 사본이 따로 있습니다(${data.tierHome}). install 이 같은 판으로 갱신합니다`);
  const list = [...markers.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const item of list) if (item.status === "conflict") notes.push(`보호 선언이 있어 정리 허용(disposable)을 적지 않습니다: ${item.path}`);
  const excludes = planExcludes(list.filter(isPending).map(markerFile));
  for (const line of excludes.problems) notes.push(`마커가 git status 에 보일 수 있습니다: ${line}`);
  return {
    home, dotHome, machine, markers: list, covered, missing, notes, signatures, data, localSeed, excludes: excludes.changes,
    legacyProtect: protect.filter(isDirectory),
    config: { file: path.join(dotHome, "config.json"), before, after: config, changed: !same(before, config) },
  };
}

const isPending = (item) => ["create", "merge"].includes(item.status);
const markerFile = (item) => path.join(item.path, item.kind === "protect" ? PROTECT_FILE : DECLARATION_FILE);
export const pendingChanges = (plan) => plan.markers.filter(isPending).length + plan.excludes.length + (plan.localSeed ? 1 : 0) + (plan.config.changed ? 1 : 0);

const KIND_TEXT = {
  protect: `${PROTECT_FILE} (tmpclean·워크트리 정리 모두 보호)`,
  tmpclean: `${DECLARATION_FILE} {"tmpclean":{"protected":true}} (tmpclean 만 보호)`,
  disposable: `${DECLARATION_FILE} {"tmpclean":{"disposable":true}} (안을 전부 정리해도 되는 폴더)`,
};
const STATUS_TEXT = { create: "만들 것", merge: "기존 파일에 더할 것", already: "이미 있음", conflict: "건너뜀", denied: "쓰기 권한 없음, 건너뜀" };

export function describePlan(plan) {
  const lines = [];
  for (const kind of ["protect", "tmpclean", "disposable"]) {
    const items = plan.markers.filter((item) => item.kind === kind);
    if (!items.length) continue;
    lines.push(`${KIND_TEXT[kind]} — ${items.length}곳`);
    for (const item of items) lines.push(`  [${STATUS_TEXT[item.status]}] ${item.path}  (${item.reason})`);
  }
  const denied = plan.markers.filter((item) => item.status === "denied");
  if (denied.length) {
    lines.push(`마커를 쓸 권한이 없어 건너뛰는 폴더 — ${denied.length}곳. tmp-clean.json·protect-targets.json·state/local.json 이 계속 보호하므로 지우지 마십시오`);
    for (const item of denied) lines.push(`  ${item.path}`);
  }
  if (plan.signatures.length) {
    lines.push("설정의 폴더 모양 규칙으로 보호");
    for (const { signature, paths } of plan.signatures) lines.push(`  ${signature.join(" + ")}: ${paths.join(", ")}`);
  }
  if (plan.covered.length) {
    lines.push(`다른 마커가 이미 덮는 폴더 — ${plan.covered.length}곳`);
    for (const item of plan.covered) lines.push(`  ${item.path}  ← ${item.by}`);
  }
  if (plan.missing.length) {
    lines.push(`이 PC 에 없는 것 — ${plan.missing.length}건`);
    for (const item of plan.missing) lines.push(`  ${item.path}  (${item.reason})`);
  }
  if (plan.excludes.length) {
    lines.push(`마커를 git status 에서 숨길 저장소별 제외 목록(커밋되지 않음) — ${plan.excludes.length}곳`);
    for (const item of plan.excludes) lines.push(`  [더할 것] ${item.file}  (${item.names.join(", ")})`);
  }
  if (plan.localSeed) lines.push(`옛 이름 규칙 ${plan.localSeed.file}: 심을 것 (${plan.localSeed.added.join(", ")})`);
  lines.push(`설정 파일 ${plan.config.file}: ${plan.config.changed ? "바꿀 것" : "그대로"}`);
  if (plan.config.changed) lines.push(...JSON.stringify(plan.config.after, null, 2).split("\n").map((line) => `  ${line}`));
  lines.push(`옮기지 않는 데이터: 결정 기록 DB ${plan.data.databases.length}개, 업무일지 ${plan.data.worklogs.length}개`);
  for (const line of plan.notes) lines.push(`알림: ${line}`);
  return lines;
}

function markerContent(item) {
  const file = markerFile(item);
  if (item.kind === "protect") return { file, text: "" };
  const value = fs.existsSync(file) ? readJson(file) : {};
  value.tmpclean = { ...value.tmpclean, [item.kind === "disposable" ? "disposable" : "protected"]: true };
  return { file, text: `${JSON.stringify(value, null, 2)}\n` };
}

const migrationsDir = (dotHome) => path.join(dotHome, "state", "migrations");
const journalFile = (dotHome, id) => path.join(migrationsDir(dotHome), id, "journal.json");

/** DB 마다 온라인 사본을 뜨고 무결성과 행 수를 적는다. 하나라도 실패하면 예외. */
async function backupDatabases(files, dir) {
  if (!files.length) return [];
  const { DatabaseSync } = await import("node:sqlite");
  fs.mkdirSync(dir, { recursive: true });
  return files.map((file) => {
    const target = path.join(dir, path.basename(file));
    const source = new DatabaseSync(file, { readOnly: true });
    try { source.prepare("VACUUM INTO ?").run(target); } finally { source.close(); }
    const copy = new DatabaseSync(target, { readOnly: true });
    try {
      const integrity = Object.values(copy.prepare("PRAGMA integrity_check").get())[0];
      if (integrity !== "ok") throw new Error(`백업 무결성 검사 실패(${file}): ${integrity}`);
      const tables = copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      const rows = Object.fromEntries(tables.map(({ name }) => [name, copy.prepare(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`).get().n]));
      return { file, backup: target, sha256: sha256(fs.readFileSync(target)), rows };
    } finally { copy.close(); }
  });
}

/** 옛 보호 폴더 가운데 마커와 설정만으로는 보호되지 않는 것. 마커를 못 써서 옛 목록에 맡긴 폴더와 그 선언을 함께 쓰는 폴더는 뺀다. */
export function unprotectedLegacy(plan) {
  const bySignature = new Set(plan.signatures.flatMap((item) => item.paths).map(key));
  const denied = new Set(plan.markers.filter((item) => item.status === "denied").map((item) => key(item.path)));
  const leftToLegacy = new Set([...denied, ...plan.covered.filter((item) => denied.has(key(item.by))).map((item) => key(item.path))]);
  return plan.legacyProtect.filter((dir) => !bySignature.has(key(dir)) && !leftToLegacy.has(key(dir)) && !outerProtection(dir).tmpclean);
}

/**
 * 계획을 적용한다. 바꿀 것이 없으면 아무것도 쓰지 않고 id 는 null 이다.
 * 도중에 실패하면 쓴 것을 되돌리고 예외를 낸다.
 */
export async function applyPlan(plan, { env = process.env, now = new Date(), write = writeChange } = {}) {
  if (!pendingChanges(plan)) return { id: null, changes: 0 };
  const id = now.toISOString().replace(/[:.]/g, "-"), file = journalFile(plan.dotHome, id), dir = path.dirname(file);
  if (fs.existsSync(dir)) throw new Error(`같은 이관 기록이 이미 있습니다: ${id}`);
  const journal = { version: 1, id, startedAt: now.toISOString(), status: "backing-up", databases: [], files: [], changes: [] };
  const save = () => writeJsonAtomic(file, journal);
  save();
  journal.databases = await backupDatabases(plan.data.databases, path.join(dir, "decision-memory"));
  for (const source of [...plan.data.worklogs, ...["config.json", "tmp-clean.json", "protect-targets.json", ...(plan.localSeed ? ["state/local.json"] : [])].map((name) => path.join(plan.dotHome, name))]) {
    if (!fs.existsSync(source)) continue;
    const data = fs.readFileSync(source), backup = path.join(dir, "files", path.relative(plan.dotHome, source));
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, data);
    journal.files.push({ file: source, backup, sha256: sha256(data) });
  }
  journal.status = "applying";
  save();
  try {
    if (plan.localSeed) writeJsonAtomic(plan.localSeed.file, plan.localSeed.value);
    // 제외 목록을 마커보다 먼저 쓴다. 그 사이 도는 릴리스가 미추적 파일을 보지 않는다.
    const wanted = [...plan.excludes.map(({ file: target, text }) => ({ file: target, text })), ...plan.markers.filter(isPending).map(markerContent)];
    if (plan.config.changed) wanted.push({ file: plan.config.file, text: `${JSON.stringify(plan.config.after, null, 2)}\n` });
    for (const item of wanted) {
      const before = fs.existsSync(item.file) ? fs.readFileSync(item.file, "utf8") : null;
      // 쓰기 전에 적는다. 쓰는 도중 멈춰도 되돌릴 수 있다.
      journal.changes.push({ file: item.file, before, after: sha256(item.text) });
      save();
      write(item);
    }
    writeMachine(plan.machine, { env, home: plan.home });
    const exposed = unprotectedLegacy(plan);
    if (exposed.length) throw new Error(`새 판정이 보호하지 못하는 옛 보호 폴더가 있습니다: ${exposed.join(", ")}`);
    journal.status = "done";
    save();
  } catch (error) {
    const undone = rollback(id, { dotHome: plan.dotHome });
    throw new Error(`이관에 실패해 되돌렸습니다(파일 ${undone.restored.length}개): ${error.message}`);
  }
  return { id, changes: pendingChanges(plan), journal: file };
}

function writeChange({ file, text }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fresh = `${file}.new-${process.pid}`;
  try { fs.writeFileSync(fresh, text); fs.renameSync(fresh, file); } finally { fs.rmSync(fresh, { force: true }); }
}

export function rollback(id, { dotHome }) {
  if (!/^[0-9TZ-]+$/.test(id)) throw new Error(`이관 ID 형식이 아닙니다: ${id}`);
  const file = journalFile(dotHome, id);
  if (!fs.existsSync(file)) {
    const known = fs.existsSync(migrationsDir(dotHome)) ? fs.readdirSync(migrationsDir(dotHome)) : [];
    throw new Error(`이관 기록이 없습니다: ${id} (있는 것: ${known.join(", ") || "없음"})`);
  }
  const journal = readJson(file), restored = [], kept = [];
  if (journal.status === "rolled-back") return { restored, kept };
  for (const change of [...journal.changes].reverse()) {
    const current = fs.existsSync(change.file) ? fs.readFileSync(change.file, "utf8") : null;
    if (current === change.before) continue;
    // 이관 뒤 사용자가 고쳤거나 지운 파일이다.
    if (current === null || sha256(current) !== change.after) { kept.push(change.file); continue; }
    if (change.before === null) fs.rmSync(change.file);
    else writeChange({ file: change.file, text: change.before });
    restored.push(change.file);
  }
  journal.status = "rolled-back";
  writeJsonAtomic(file, journal);
  return { restored, kept };
}
