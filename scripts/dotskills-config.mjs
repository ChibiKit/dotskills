/**
 * dotskills-config — 설정을 읽고, 검사하고, 층을 합친다.
 *
 *   우선순위: CLI > 프로젝트 .dotskills/config.json > 이 홈의 켬·끔 state/homes.json > 사용자 <DOTSKILLS_HOME>/config.json > 코어 기본값
 *
 * config.json 은 그 DOTSKILLS_HOME 을 쓰는 모든 홈에 적용되고, 홈에 따로 적은 켬·끔만 그보다 앞선다. 여러 홈이 함께 쓸 때 enable·disable 은 state/homes.json 에
 * 그 홈의 것만 적어, 한 홈에서 끈 플러그인이 다른 홈에서 지워지지 않게 한다.
 *
 * 세 가지 안전 불변식:
 *   1. 보호 목록(protectedPaths)은 모든 층의 합집합이다. 어느 층도 다른 층의 보호를 풀지 못한다.
 *   2. 프로젝트 설정은 조이기만 한다. 플러그인 활성화·로컬 플러그인·정리 루트 추가는 무시하고 경고한다.
 *   3. 로컬 플러그인은 `local/` 이름만 쓰며 코어 플러그인과 명령을 덮지 못한다(lib/registry.mjs 가 검사).
 *
 * 설정은 여러 PC 가 함께 쓰므로 절대경로와 시크릿을 담지 않는다. 이 PC 만의 값은 state/local.json 에 둔다.
 * 형식은 schemas/config.v1.json 하나가 정하고 엔진(engine/src/tmpclean/settings.rs)도 같은 파일로 검사한다.
 * 훅 설치본은 worktree-safety.mjs 와 나란히 놓이므로 이 파일은 Node 내장 모듈만 쓴다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 설치본은 스키마를 같은 폴더에 두고, 저장소에서는 schemas/ 를 본다.
const SCHEMA_FILES = [path.join(HERE, "dotskills-config.v1.json"), path.join(HERE, "..", "schemas", "config.v1.json")];

export const DEFAULTS = Object.freeze({
  version: 1,
  language: { messages: "auto", replies: "auto" },
  hosts: { claude: "auto", codex: "auto", antigravity: "auto", opencode: "auto", grok: "auto" },
  enabledPlugins: {},
  localPlugins: [],
  protectedPaths: [],
  tmpClean: { enabled: true, days: 3, extraRoots: [] },
  worktreeCleanup: { enabled: true, integrationBranches: ["main", "master"], temporaryNamePatterns: [] },
  hooks: { languageGate: "off", decisionReminder: "off", onError: "allow" },
  models: { tiers: {} },
  privacy: { denyTerms: [], allowEmails: [] },
});

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let cachedSchema;

export function loadSchema() {
  if (!cachedSchema) cachedSchema = JSON.parse(fs.readFileSync(SCHEMA_FILES.find((file) => fs.existsSync(file)) ?? SCHEMA_FILES.at(-1), "utf8"));
  return cachedSchema;
}

/** 이 저장소의 스키마가 쓰는 키워드만 아는 검사기. 모르는 키워드는 조용히 넘기지 않고 예외를 낸다. */
const ANNOTATIONS = new Set(["$schema", "$defs", "title", "description", "default"]);
function check(schema, value, at, root, errors) {
  const kinds = { object: isObject, array: Array.isArray, string: (v) => typeof v === "string", boolean: (v) => typeof v === "boolean", integer: Number.isInteger };
  const passes = (sub) => { const found = []; check(sub, value, at, root, found); return !found.length; };
  for (const [key, rule] of Object.entries(schema)) {
    if (ANNOTATIONS.has(key) || key === "then") continue;
    switch (key) {
      case "$ref": check(rule.split("/").slice(1).reduce((node, part) => node[part], root), value, at, root, errors); break;
      case "type": if (!kinds[rule](value)) { errors.push(`${at}: ${rule} 형식이어야 합니다`); return; } break;
      case "const": if (!sameValue(value, rule)) errors.push(`${at}: ${JSON.stringify(rule)} 이어야 합니다`); break;
      case "enum": if (!rule.some((item) => sameValue(item, value))) errors.push(`${at}: ${rule.join(" | ")} 중 하나여야 합니다`); break;
      case "pattern": if (typeof value === "string" && !new RegExp(rule, "u").test(value)) errors.push(`${at}: 허용하지 않는 형식입니다`); break;
      case "minLength": if (typeof value === "string" && value.length < rule) errors.push(`${at}: 비어 있습니다`); break;
      case "minimum": if (typeof value === "number" && value < rule) errors.push(`${at}: ${rule} 이상이어야 합니다`); break;
      case "minItems": if (Array.isArray(value) && value.length < rule) errors.push(`${at}: 항목이 ${rule}개 이상 필요합니다`); break;
      case "items": if (Array.isArray(value)) value.forEach((item, i) => check(rule, item, `${at}[${i}]`, root, errors)); break;
      case "required": if (isObject(value)) for (const name of rule) if (!Object.hasOwn(value, name)) errors.push(`${at}.${name}: 필요합니다`); break;
      case "properties": if (isObject(value)) for (const [name, sub] of Object.entries(rule)) if (Object.hasOwn(value, name)) check(sub, value[name], `${at}.${name}`, root, errors); break;
      case "additionalProperties":
        if (isObject(value)) for (const name of Object.keys(value)) {
          if (Object.hasOwn(schema.properties ?? {}, name)) continue;
          if (rule === false) errors.push(`${at}.${name}: 알 수 없는 항목입니다`);
          else check(rule, value[name], `${at}.${name}`, root, errors);
        }
        break;
      case "oneOf": if (rule.filter(passes).length !== 1) errors.push(`${at}: ${rule.map((r) => r.required?.join("+")).join(" | ")} 중 정확히 하나가 필요합니다`); break;
      case "if": if (passes(rule) && schema.then) check(schema.then, value, at, root, errors); break;
      default: throw new Error(`스키마 키워드를 지원하지 않습니다: ${key}`);
    }
  }
}

const ABSOLUTE_PATH = /^(?:[A-Za-z]:|[\\/~]|file:)/;
// 값은 출력하지 않고 자리만 알린다.
const SECRET_FORMS = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./, /:\/\/[^/\s:@]+:[^/\s@]+@/,
];

function findUnsafe(value, at, errors) {
  if (typeof value === "string") {
    if (ABSOLUTE_PATH.test(value)) errors.push(`${at}: 절대경로는 넣을 수 없습니다`);
    if (SECRET_FORMS.some((form) => form.test(value))) errors.push(`${at}: 시크릿 형식의 값은 넣을 수 없습니다`);
  } else if (Array.isArray(value)) value.forEach((item, i) => findUnsafe(item, `${at}[${i}]`, errors));
  else if (isObject(value)) for (const [name, item] of Object.entries(value)) {
    findUnsafe(name, `${at}.(키)`, errors);
    findUnsafe(item, `${at}.${name}`, errors);
  }
}

/** 문제 목록. 비어 있으면 유효하다. */
export function validateConfig(value) {
  const errors = [];
  if (isObject(value) && Number.isInteger(value.version) && value.version > 1) return [`config.version: 이 판이 모르는 상위 버전(${value.version})입니다. dotskills 를 올려 주십시오`];
  const schema = loadSchema();
  check(schema, value, "config", schema, errors);
  findUnsafe(value, "config", errors);
  return errors;
}

const readText = (file) => {
  try { return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
};

function readLayer(file) {
  let text;
  try { text = readText(file); } catch (err) { return { file, errors: [`읽을 수 없습니다(${err.code})`] }; }
  if (text === null) return { file, value: null, errors: [] };
  let value;
  try { value = JSON.parse(text); } catch { return { file, errors: ["JSON 이 손상됐습니다"] }; }
  const errors = validateConfig(value);
  return errors.length ? { file, errors } : { file, value, errors };
}

export const dotskillsHome = ({ env = process.env, home = os.homedir() } = {}) => path.resolve(env.DOTSKILLS_HOME || path.join(home, ".dotskills"));

function realPath(target) {
  const full = path.resolve(target);
  try { return fs.realpathSync.native(full); } catch { return path.dirname(full) === full ? full : path.join(realPath(path.dirname(full)), path.basename(full)); }
}

/** 같은 곳을 가리키는 경로면 같은 글. 링크와 짧은 이름을 풀고, Windows 에서는 대소문자를 가리지 않는다. 없는 경로는 있는 조상까지만 푼다. */
export const pathKey = (target) => (process.platform === "win32" ? realPath(target).toLowerCase() : realPath(target));

const homesFile = (options) => path.join(dotskillsHome(options), "state", "homes.json");

/** 홈마다 따로 적은 켬·끔: { version, homes: [{ home, enabledPlugins }] } */
function readHomes(options) {
  const file = homesFile(options), fail = (why) => ({ homes: [], errors: [`${file}: ${why}`] });
  let value;
  try { value = JSON.parse(readText(file) ?? '{"version":1,"homes":[]}'); } catch { return fail("읽을 수 없거나 JSON 이 손상됐습니다"); }
  const valid = value?.version === 1 && Array.isArray(value.homes) && value.homes.every((item) => typeof item?.home === "string" && isObject(item.enabledPlugins) && Object.values(item.enabledPlugins).every((on) => typeof on === "boolean"));
  return valid ? { homes: value.homes, errors: [] } : fail("형식이 올바르지 않습니다");
}

/** 이 홈에만 적용할 켬·끔을 적는다. on 이 null 이면 지워 config.json 의 값을 따르게 한다. 적은 파일을 돌려준다. */
export function saveHomePlugin(name, on, { env = process.env, home = os.homedir() } = {}) {
  const file = homesFile({ env, home }), { homes, errors } = readHomes({ env, home });
  if (errors.length) throw new Error(errors.join("; "));
  const mine = (item) => pathKey(item.home) === pathKey(home);
  const { [name]: before, ...rest } = homes.find(mine)?.enabledPlugins ?? {};
  if (on === null && before === undefined) return file;
  const enabledPlugins = on === null ? rest : { ...rest, [name]: on };
  writeJsonAtomic(file, { version: 1, homes: [...homes.filter((item) => !mine(item)), ...(Object.keys(enabledPlugins).length ? [{ home: path.resolve(home), enabledPlugins }] : [])] });
  return file;
}

/** cwd 에서 위로 올라가며 처음 만나는 .dotskills/config.json. 저장소 경계(.git)를 넘지 않고, 사용자 설정은 프로젝트 설정으로 세지 않는다. */
export function findProjectConfig(cwd, userFile) {
  if (!cwd) return null;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const file = path.join(dir, ".dotskills", "config.json");
    if (path.relative(file, userFile) !== "" && fs.existsSync(file)) return file;
    if (fs.existsSync(path.join(dir, ".git")) || path.dirname(dir) === dir) return null;
  }
}

function mergeObjects(base, over) {
  const out = { ...base };
  for (const [key, value] of Object.entries(over ?? {})) out[key] = isObject(value) && isObject(base?.[key]) ? mergeObjects(base[key], value) : value;
  return out;
}

const union = (a, b) => [...a, ...b.filter((item) => !a.some((have) => sameValue(have, item)))];
const mergeLayer = (base, over) => ({ ...mergeObjects(base, over), protectedPaths: union(base.protectedPaths, over?.protectedPaths ?? []) });

/** 프로젝트가 적은 것 중 조이는 값만 남긴다. 버린 항목은 warnings 로 알린다. */
function tightenOnly(project, base, warnings) {
  const kept = { protectedPaths: project.protectedPaths ?? [] };
  /** 언제나 false 를 돌려줘 filter 에서 그대로 빠지게 한다. */
  const drop = (name) => {
    warnings.push(`프로젝트 설정의 ${name} 은(는) 적용하지 않습니다(프로젝트는 보호를 더하기만 할 수 있습니다)`);
    return false;
  };
  if (project.language) kept.language = project.language;
  const disabled = Object.entries(project.enabledPlugins ?? {}).filter(([name, on]) => on === false || drop(`enabledPlugins.${name}`));
  if (disabled.length) kept.enabledPlugins = Object.fromEntries(disabled);
  const tmp = project.tmpClean ?? {};
  kept.tmpClean = {
    ...(tmp.enabled === false ? { enabled: false } : {}),
    ...(tmp.days > base.tmpClean.days ? { days: tmp.days } : {}),
  };
  if (tmp.enabled === true && !base.tmpClean.enabled) drop("tmpClean.enabled");
  if (tmp.days < base.tmpClean.days) drop("tmpClean.days");
  if (tmp.extraRoots) drop("tmpClean.extraRoots");
  const worktree = project.worktreeCleanup ?? {};
  kept.worktreeCleanup = worktree.enabled === false ? { enabled: false } : {};
  if (worktree.enabled === true && !base.worktreeCleanup.enabled) drop("worktreeCleanup.enabled");
  for (const key of ["integrationBranches", "temporaryNamePatterns"]) if (worktree[key]) drop(`worktreeCleanup.${key}`);
  const strength = { off: 0, warn: 1, block: 2, allow: 0 };
  kept.hooks = Object.fromEntries(Object.entries(project.hooks ?? {}).filter(([key, value]) => strength[value] >= strength[base.hooks[key]] || drop(`hooks.${key}`)));
  if (project.privacy?.denyTerms) kept.privacy = { denyTerms: union(base.privacy.denyTerms, project.privacy.denyTerms) };
  if (project.privacy?.allowEmails) drop("privacy.allowEmails");
  for (const key of ["localPlugins", "hosts", "models", "profile"]) if (project[key]) drop(key);
  return kept;
}

/**
 * @returns {{ok:boolean, errors:string[], warnings:string[], config:object, files:{user:string, project:string|null}}}
 * ok 가 false 면 config 는 기본값이며, 자동 삭제를 하는 쪽은 아무것도 지우면 안 된다.
 */
export function loadConfig({ env = process.env, home = os.homedir(), cwd = null, cli = null } = {}) {
  const userFile = path.join(dotskillsHome({ env, home }), "config.json");
  const projectFile = findProjectConfig(cwd, userFile);
  const errors = [], warnings = [];
  const read = (file) => {
    const layer = readLayer(file);
    errors.push(...layer.errors.map((line) => `${file}: ${line}`));
    return layer.value ?? null;
  };
  const user = read(userFile);
  const project = projectFile ? read(projectFile) : null;
  const { homes, errors: homeErrors } = readHomes({ env, home });
  errors.push(...homeErrors);
  let config = mergeLayer(DEFAULTS, user);
  const own = homes.length ? homes.find((item) => pathKey(item.home) === pathKey(home)) : null;
  if (own) config = mergeLayer(config, { enabledPlugins: own.enabledPlugins });
  if (project) config = mergeLayer(config, tightenOnly(project, config, warnings));
  if (cli) config = mergeLayer(config, cli);
  return { ok: !errors.length, errors, warnings, config: errors.length ? structuredClone(DEFAULTS) : structuredClone(config), files: { user: userFile, project: projectFile } };
}

/** 검사를 통과한 설정만 임시 파일에 쓴 뒤 바꿔 넣는다. */
export function saveUserConfig(config, { env = process.env, home = os.homedir() } = {}) {
  const errors = validateConfig(config);
  if (errors.length) throw new Error(`설정을 저장하지 않았습니다: ${errors.join("; ")}`);
  const file = path.join(dotskillsHome({ env, home }), "config.json");
  writeJsonAtomic(file, config);
  return file;
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fresh = `${file}.new-${process.pid}`;
  try {
    fs.writeFileSync(fresh, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(fresh, file);
  } finally {
    fs.rmSync(fresh, { force: true });
  }
}

/** 사용자 층만 읽는다(수정할 때 쓴다). 손상됐으면 덮어쓰지 않도록 예외를 낸다. */
export function readUserConfig({ env = process.env, home = os.homedir() } = {}) {
  const layer = readLayer(path.join(dotskillsHome({ env, home }), "config.json"));
  if (layer.errors.length) throw new Error(`${layer.file}: ${layer.errors.join("; ")}`);
  return layer.value ?? { version: 1 };
}

const LOCAL_LISTS = ["protectBoth", "protectTmpclean", "protectWorktreePath", "integrationBranches", "backupDenyRoots", "worklogRoots", "projectRuleHeadings", "pushCommands", "codexMarketplaces"];
/**
 * 이 PC 만의 값(state/local.json). 절대경로를 담을 수 있고 다른 PC 로 옮기지 않는다.
 * 이관 전 판이 코드에 갖고 있던 이름 규칙도 여기로 옮겨 와, 마커를 놓기 전까지 옛 보호를 유지한다.
 */
export function loadLocalState({ env = process.env, home = os.homedir() } = {}) {
  const file = path.join(dotskillsHome({ env, home }), "state", "local.json");
  const text = readText(file);
  const value = text === null ? {} : JSON.parse(text);
  if (!isObject(value)) throw new Error(`${file}: 객체여야 합니다`);
  const out = { backupDir: value.backupDir ?? null };
  if (out.backupDir !== null && typeof out.backupDir !== "string") throw new Error(`${file}: backupDir 는 문자열이어야 합니다`);
  for (const key of LOCAL_LISTS) {
    out[key] = value[key] ?? [];
    if (!Array.isArray(out[key]) || !out[key].every((item) => typeof item === "string" && item.trim())) throw new Error(`${file}: ${key} 는 문자열 배열이어야 합니다`);
  }
  return out;
}

/** `${HOME}/keep` 같은 옮길 수 있는 경로를 이 PC 의 경로로 푼다. 환경변수가 없으면 null. */
export function resolvePortablePath(text, { env = process.env, home = os.homedir() } = {}) {
  const match = /^\$\{([^}]+)\}(.*)$/u.exec(text);
  const base = { HOME: home, TEMP: env.TEMP || env.TMP || env.TMPDIR || os.tmpdir(), DOTSKILLS_HOME: dotskillsHome({ env, home }) }[match?.[1]]
    ?? (match?.[1].startsWith("env:") ? env[match[1].slice(4)] : null);
  return base ? path.join(base, ...match[2].split("/")) : null;
}
