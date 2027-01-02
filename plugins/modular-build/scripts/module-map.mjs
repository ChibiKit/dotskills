#!/usr/bin/env node
/**
 * module-map — MODULE_MAP.md 스캐폴딩 + 드리프트 검사.
 *
 * 지도는 낡는다. 이 프로젝트에서 실제로 겪은 실패다(frontier_map 45일 stale → 재탕 3회).
 * 그래서 이 스크립트가 존재한다. 지도를 예쁘게 만드는 게 아니라, 지도와 파일시스템이
 * 어긋난 순간을 기계가 잡아내는 게 목적이다. 사람의 성실성에 기대지 않는다.
 *
 *   node module-map.mjs init  [--root DIR]   현재 트리에서 MODULE_MAP.md 초안 생성
 *   node module-map.mjs check [--root DIR] [--recursive] [--strict]   지도 드리프트와 미분류 텍스트 검사
 *   node module-map.mjs stat  [--root DIR]   규모만 출력
 *   node module-map.mjs sync  [--root DIR]   지도의 `- 파일:` 줄만 디스크 기준으로 재생성 (산문은 그대로)
 *
 * 종료 코드: 0 성공, 1 드리프트·엄격 모드 미분류·읽기 실패·지도 없음(check·sync)·lang-map/ext 오류,
 *           2 사용법 오류(알 수 없는 명령·옵션, 값이 없거나 두 번 적은 --root)·.modular-build.json 파싱 실패·init 대상 지도가 이미 있음·init 할 소스 없음.
 *
 * 설정(선택): 프로젝트 루트의 .modular-build.json
 *   { "soft": 400, "hard": 800, "ignore": ["legacy/**"], "ext": [".py",".ts"] }
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";

export function loadLangMap() {
  const categories = ["source", "data", "generated", "ignore"];
  const extensions = new Map();
  let names;
  try {
    const config = JSON.parse(fs.readFileSync(new URL("../lang-map.json", import.meta.url), "utf8"));
    if (config?.version !== 1) throw new Error("version 값은 1이어야 합니다.");
    for (const category of categories) {
      if (!Array.isArray(config[category])) throw new Error(`${category}는 배열이어야 합니다.`);
      for (const ext of config[category]) {
        if (typeof ext !== "string" || !/^\.[^./\\\s\x00-\x1f]+$/u.test(ext) || ext !== ext.toLowerCase()) {
          throw new Error(`잘못된 확장자: ${JSON.stringify(ext)}`);
        }
        if (extensions.has(ext)) throw new Error(`중복 확장자: ${ext}`);
        extensions.set(ext, category);
      }
    }
    if (!config.names || typeof config.names !== "object" || Array.isArray(config.names)) {
      throw new Error("names는 객체여야 합니다.");
    }
    names = new Map(Object.entries(config.names));
    for (const [name, category] of names) {
      if (!categories.includes(category)) throw new Error(`잘못된 names 분류: ${name}`);
    }
  } catch (error) {
    throw new Error(`lang-map.json 읽기 실패: ${error.message}`);
  }
  return name => names.get(name) ?? extensions.get(path.extname(name).toLowerCase());
}

export function sourceMatcher(classify, ext) {
  if (ext === undefined) return name => classify(name) === "source";
  if (!Array.isArray(ext) || ext.some(value => typeof value !== "string")) {
    throw new Error(".modular-build.json 설정 오류: ext는 문자열 배열이어야 합니다.");
  }
  const allowed = new Set(ext.map(value => value.toLowerCase()));
  return name => allowed.has(path.extname(name).toLowerCase());
}

const DEFAULTS = {
  soft: 400,          // 초과 = 경고. 분할 계획을 지도에 적어라.
  hard: 800,          // 초과 = 여기에 코드를 더 넣기 전에 먼저 쪼개라.
  // 생성물·의존성만 건너뛴다. 이름으로 소스를 거르면 진짜 모듈을 놓친다 —
  // 실제로 "env"를 넣었다가 phase3/env(3065줄 RL 환경)가 통째로 빠졌다.
  // data/models/assets/media는 스캔하고 파일별 분류를 적용한다.
  // vendor 는 src 아래에 있으면 건너뛰지 않는다(ownVendor).
  skipDirs: ["node_modules", ".git", "__pycache__", "dist", "build", "out", ".next", ".astro",
             ".venv", "venv", "coverage", ".pytest_cache", ".mypy_cache", ".ruff_cache",
             "vendor", "target", "logs", "backups"],
  ignore: [],
};

const MAP_CANDIDATES = ["MODULE_MAP.md", path.join("docs", "MODULE_MAP.md")];

// ---------- args ----------
const argv = process.argv.slice(2);
const cmd = argv[0] ?? "check";
let recursiveCheck = false, strict = false;
let ROOT, CFG, IGNORE_RE, classify, isSource;
let readFailures = 0, unclassifiedCount = 0;

/** 옵션을 읽어 검사할 폴더를 돌려준다. 잘못 적었으면 까닭을 던진다. `check` 의 규칙과 글은 엔진의 `map/check.rs` 와 같다. */
function parseOptions(args) {
  let root;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--root") {
      const dir = args[++i];
      if (!dir || dir.startsWith("-")) throw new Error("--root 에 폴더를 적어야 합니다");
      if (root !== undefined) throw new Error("--root 는 한 번만 적어야 합니다");
      root = dir;
    } else if (cmd === "check" && arg === "--recursive") recursiveCheck = true;
    else if (cmd === "check" && arg === "--strict") strict = true;
    else throw new Error(`알 수 없는 옵션: ${arg}`);
  }
  return path.resolve(root ?? ".");
}

function loadConfig(root) {
  const p = path.join(root, ".modular-build.json");
  let text;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { ...DEFAULTS };
    throw error;
  }
  try {
    return { ...DEFAULTS, ...JSON.parse(text) };
  } catch (e) {
    console.error(`.modular-build.json 파싱 실패: ${e.message}`);
    process.exit(2);
  }
}

// ---------- fs ----------
function globToRe(g) {
  return new RegExp("^" + g.split("**").map(s =>
    s.split("*").map(x => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")
  ).join(".*") + "$");
}
function ignored(rel) { return IGNORE_RE.some(re => re.test(rel)); }

function excluded(rel) {
  if (rel === ".modular-build.json" || path.posix.basename(rel) === ".git" || ignored(rel)) return true;
  for (let dir = path.posix.dirname(rel); dir !== "."; dir = path.posix.dirname(dir)) {
    if (excludedDirectory(dir)) return true;
  }
  return false;
}

/** `src` 아래의 vendor 는 받아 온 의존성이 아니라 프로젝트의 모듈로 본다. 빼려면 설정의 `ignore` 에 적는다. */
function ownVendor(rel) {
  return path.posix.basename(rel) === "vendor" && path.posix.dirname(rel).split("/").includes("src");
}

function excludedDirectory(rel) {
  const name = path.posix.basename(rel);
  return name.startsWith(".") || (CFG.skipDirs.includes(name) && !ownVendor(rel)) || ignored(rel);
}

function reportReadError(rel, error) {
  readFailures++;
  console.error(`파일 읽기 실패: ${rel} — ${error.message}`);
}

function entryAt(abs) {
  try {
    return fs.lstatSync(abs);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function* walk(dir, onError = reportReadError) {
  let entries;
  try {
    entries = fs.readdirSync(fs.realpathSync(dir), { withFileTypes: true });
  } catch (error) {
    onError(path.relative(ROOT, dir) || ".", error);
    return;
  }
  // 파일시스템마다 나열 순서가 다르다. 엔진의 scan.rs 와 같은 순서(UTF-16 코드 단위)로 맞춘다.
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const rel = path.relative(ROOT, abs).split(path.sep).join("/");
    if (e.isDirectory()) {
      if (!excludedDirectory(rel)) yield* walk(abs, onError);
    } else {
      yield rel;
    }
  }
}

// 인덱스의 일반 파일도 작업 트리에서 링크나 디렉터리로 바뀌었을 수 있습니다.
function isWorkingFile(rel) {
  let dir = ROOT;
  const parts = rel.split("/");
  const name = parts.pop();
  for (const part of parts) {
    dir = path.join(dir, part);
    if (!entryAt(dir)?.isDirectory()) return false;
  }
  return entryAt(path.join(dir, name))?.isFile() ?? false;
}

function lineCount(rel, onError = reportReadError) {
  try {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    let n = 1;
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++;
    return n;
  } catch (error) {
    onError(rel, error);
    return null;
  }
}

function indexedPaths() {
  let dir = ROOT;
  while (!entryAt(path.join(dir, ".git"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  const git = args => execFileSync("git", args, {
    cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const top = fs.realpathSync(git(["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, ""));
  const fromTop = path.relative(top, fs.realpathSync(ROOT));
  if (fromTop === ".." || fromTop.startsWith(".." + path.sep) || path.isAbsolute(fromTop)) return null;
  const entries = git(["ls-files", "--cached", "--stage", "-z", "--", "."]).split("\0").filter(Boolean);
  if (fromTop && !entries.length) return null;

  const tracked = entries.filter(entry => /^100(?:644|755) /.test(entry))
    .map(entry => entry.slice(entry.indexOf("\t") + 1));
  if (!recursiveCheck) return tracked;
  const added = git(["ls-files", "--others", "--exclude-standard", "-z", "--", "."]);
  return tracked.concat(added.split("\0").filter(Boolean));
}

function scanFiles(onError = reportReadError) {
  let indexed;
  try {
    indexed = indexedPaths();
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    console.error(`Git 목록 조회 실패, 디렉터리 순회: ${detail.split(/\r?\n/).join(" ")}`);
  }
  const files = new Set();
  for (const rel of indexed ?? walk(ROOT, onError)) {
    if (excluded(rel)) continue;
    try {
      if (isWorkingFile(rel)) files.add(rel);
    } catch (error) {
      onError(rel, error);
    }
  }
  return [...files];
}

function isText(rel, onError = reportReadError) {
  try {
    const file = fs.openSync(path.join(ROOT, rel), "r");
    try {
      const sample = Buffer.alloc(8192);
      let length = 0;
      while (length < sample.length) {
        const count = fs.readSync(file, sample, length, sample.length - length, length);
        if (!count) break;
        length += count;
      }
      // write만 호출하면 끝의 미완성 UTF-8 문자는 디코더에 남습니다.
      const prefix = new StringDecoder("utf8").write(sample.subarray(0, length));
      return !prefix.includes("\0");
    } finally {
      fs.closeSync(file);
    }
  } catch (error) {
    onError(rel, error);
    return false;
  }
}

function inspectFiles() {
  const counts = new Map();
  const unknown = [];
  const maps = new Set();
  for (const rel of scanFiles()) {
    if (path.posix.basename(rel) === "MODULE_MAP.md") maps.add(rel);
    const name = path.posix.basename(rel);
    if (isSource(name)) {
      counts.set(rel, lineCount(rel));
    } else if (!classify(name) && isText(rel)) {
      unknown.push(rel);
    }
  }
  return { counts, maps, unknown: unknown.sort() };
}

// ---------- map parsing ----------
// 엄격한 형식만 읽는다. 느슨하게 파싱하면 드리프트를 놓친다.
//   ### `<디렉터리 경로>` — <모듈 이름>
//   - 파일: `a.py`, `b.py`
function findMapPath(root) {
  for (const c of MAP_CANDIDATES) {
    const p = path.join(root, c);
    if (entryAt(p)) return p;
  }
  return null;
}

// 모듈 경로가 `/**` 로 끝나면 하위 디렉터리까지 한 모듈로 묶는다.
// 라우트 트리처럼 디렉터리는 잘게 갈라지지만 책임은 하나인 경우가 실제로 흔하다
// (파일 기반 라우팅의 src/pages/[lang], /blog, /docs/... 를 각각 모듈로 세면 지도가 소음이 된다).
// 이때 파일 목록은 모듈 루트 기준 상대 경로로 적는다. 예: `[lang]/index.astro`
function parseMap(mapPath, onError = reportReadError) {
  let text;
  try {
    text = fs.readFileSync(mapPath, "utf8");
  } catch (error) {
    onError(path.relative(ROOT, mapPath), error);
    return null;
  }
  const lines = text.split(/\r?\n/);
  const modules = [], content = [];
  let cur = null;
  // 코드 펜스 안은 예시지 선언이 아니다. 형식 설명을 펜스로 적어두면 그 예시가 모듈로 잡혀
  // 영구 거짓 드리프트가 나고, check 가 절대 통과하지 못해 규칙 자체가 무시된다.
  let inFence = false;
  for (const [index, raw] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    content.push(raw);
    const h = raw.match(/^###\s+`([^`]+)`/);
    if (h) {
      let dir = h[1].replace(/\/+$/, "");
      const deep = dir.endsWith("/**");
      if (deep) dir = dir.slice(0, -3).replace(/\/+$/, "");
      cur = { dir, deep, files: [], fileLines: [], intents: [] };
      modules.push(cur);
      continue;
    }
    if (!cur) continue;
    const intent = raw.match(/^-\s*(?:의도|intent):\s*`([^`]+)`\s*(.*)$/i);
    if (intent) cur.intents.push([intent[1], intent[2].trim()]);
    const f = raw.match(/^-\s*파일:\s*(.*)$/);
    if (f) {
      cur.fileLines.push(index);
      for (const m of f[1].matchAll(/`([^`]+)`/g)) cur.files.push(m[1].split("(")[0].trim());
    }
  }
  return { text, lines, modules, content };
}

// 모듈이 실제로 담고 있는 파일 (모듈 루트 기준 상대 경로)
function filesOf(mod, actual) {
  const out = [];
  for (const f of actual) {
    const d = path.posix.dirname(f);
    const hit = mod.deep ? (d === mod.dir || d.startsWith(mod.dir + "/")) : d === mod.dir;
    if (hit) out.push(mod.deep ? path.posix.relative(mod.dir, f) : path.posix.basename(f));
  }
  return out;
}

// ---------- commands ----------
function groupByDir(files) {
  const g = new Map();
  for (const f of files) {
    const d = path.posix.dirname(f);
    if (!g.has(d)) g.set(d, []);
    g.get(d).push(f);
  }
  return g;
}

function cmdStat({ counts: sourceCounts }) {
  const counts = [...sourceCounts].map(([f, n]) => [n, f]).sort((a, b) => b[0] - a[0]);
  const total = counts.reduce((s, [n]) => s + n, 0);
  const med = counts.length ? counts[Math.floor(counts.length / 2)][0] : 0;
  console.log(`파일 ${counts.length}개 / 총 ${total.toLocaleString()}줄 / 중앙값 ${med}줄`);
  console.log(`soft(${CFG.soft}) 초과 ${counts.filter(([n]) => n > CFG.soft).length}개 · hard(${CFG.hard}) 초과 ${counts.filter(([n]) => n > CFG.hard).length}개`);
  for (const [n, f] of counts.slice(0, 10)) {
    const tag = n > CFG.hard ? "HARD" : n > CFG.soft ? "soft" : "    ";
    console.log(`  ${tag} ${String(n).padStart(6)}줄  ${f}`);
  }
  return 0;
}

function cmdInit({ counts }) {
  const existing = findMapPath(ROOT);
  if (existing) {
    console.error(`이미 존재: ${path.relative(ROOT, existing)} — 덮어쓰지 않는다. 갱신은 사람이 한다.`);
    return 2;
  }
  const files = [...counts.keys()];
  if (!files.length) { console.error("소스 파일을 찾지 못했다. --root 를 확인하라."); return 2; }
  const groups = [...groupByDir(files)].sort((a, b) => a[0].localeCompare(b[0]));
  const stamp = new Date().toISOString().slice(0, 10);

  const L = [];
  L.push("# MODULE MAP");
  L.push("");
  L.push(`<!-- modular-build v1 · 초안 ${stamp} · 검사: node <plugin>/scripts/module-map.mjs check -->`);
  L.push("");
  L.push("이 파일은 초안이다. 각 모듈의 **책임 / 공개 인터페이스 / 의존 방향 / 금지사항**은");
  L.push("사람이 채워야 한다. 디렉터리 목록만으로는 `ls`와 다를 바 없고, 토큰도 아껴주지 못한다.");
  L.push("");
  L.push("형식 규칙 (검사기가 이 형식만 읽는다):");
  L.push("- 모듈 제목은 ``` ### `경로` — 이름 ``` 형태");
  L.push("- 파일 목록은 ``` - 파일: `a.py`, `b.py` ``` 형태");
  L.push("");
  L.push("## 모듈");
  L.push("");
  for (const [dir, fs_] of groups) {
    const withN = fs_.map(f => [path.posix.basename(f), counts.get(f)]).sort((a, b) => b[1] - a[1]);
    L.push(`### \`${dir}\` — TODO 이름`);
    L.push("- 책임: TODO (한 문장. 두 문장이 필요하면 모듈이 두 개다)");
    L.push("- 공개 인터페이스: TODO (밖에서 부르는 것만. 나머지는 내부다)");
    L.push("- 의존: TODO (이 모듈이 부르는 쪽. 역방향이 생기면 순환이다)");
    L.push("- 금지: TODO (없으면 `없음`)");
    L.push("- 파일: " + withN.map(([n, c]) => {
      const tag = c > CFG.hard ? " (HARD)" : c > CFG.soft ? " (soft)" : "";
      return `\`${n}\`${tag ? ` ${c}줄${tag}` : ""}`;
    }).join(", "));
    L.push("");
  }
  const out = path.join(ROOT, "MODULE_MAP.md");
  fs.writeFileSync(out, L.join("\n"), "utf8");
  console.log(`생성: ${path.relative(ROOT, out)} (모듈 ${groups.length}개)`);
  console.log("TODO를 채우기 전까지는 지도가 아니라 목록이다.");
  return 0;
}

function cmdCheck({ counts, unknown }, mapPath = findMapPath(ROOT), parsed, base = ROOT) {
  if (unknown.length) {
    console.log(`미분류 ${unknown.length}건`);
    for (const rel of unknown) console.log(`  ${rel}`);
  }
  if (!mapPath) {
    console.log(`MODULE_MAP.md 없음 (${ROOT})`);
    console.log("생성: node <plugin>/scripts/module-map.mjs init");
    return 1;
  }
  parsed ??= parseMap(mapPath);
  if (!parsed) return 1;
  const { text, modules } = parsed;
  const actual = [...counts.keys()];
  const actualByDir = groupByDir(actual);

  const missingDir = [];   // 지도에 있으나 실제로 없는 디렉터리
  const missingFile = [];  // 지도에 있으나 실제로 없는 파일
  const unlisted = [];     // 실제로 있으나 지도에 없는 파일
  const oversize = [];     // 임계 초과
  const todo = (text.match(/TODO/g) || []).length;

  const covers = (dir) => modules.some(m =>
    m.deep ? (dir === m.dir || dir.startsWith(m.dir + "/")) : dir === m.dir);

  for (const m of modules) {
    const abs = path.join(base, m.dir);
    if (!entryAt(abs)) { missingDir.push(m.dir + (m.deep ? "/**" : "")); continue; }
    const real = filesOf(m, actual);
    if (m.fileLines.length) {
      for (const f of m.files) if (!real.includes(f)) missingFile.push(`${m.dir}/${f}`);
      for (const f of real) if (!m.files.includes(f)) unlisted.push(`${m.dir}/${f}`);
    }
  }
  for (const [dir, files] of actualByDir) {
    if (!covers(dir)) for (const f of files) unlisted.push(f);
  }
  for (const [f, n] of counts) {
    if (n > CFG.soft) oversize.push([n, f]);
  }
  oversize.sort((a, b) => b[0] - a[0]);

  const hard = oversize.filter(([n]) => n > CFG.hard);
  const drift = missingDir.length + missingFile.length + unlisted.length;

  console.log(`지도: ${path.relative(ROOT, mapPath)} · 모듈 ${modules.length}개 · 소스 ${actual.length}개`);
  const show = (label, arr, n = 12) => {
    if (!arr.length) return;
    console.log(`\n${label} (${arr.length})`);
    for (const x of arr.slice(0, n)) console.log(`  ${x}`);
    if (arr.length > n) console.log(`  … 외 ${arr.length - n}개`);
  };
  show("지도에 있으나 사라진 디렉터리", missingDir);
  show("지도에 있으나 사라진 파일", missingFile);
  show("실제로 있으나 지도에 없음", unlisted);
  if (hard.length) {
    console.log(`\nhard(${CFG.hard}줄) 초과 — 여기에 코드를 더 넣기 전에 분할 (${hard.length})`);
    for (const [n, f] of hard.slice(0, 12)) console.log(`  ${String(n).padStart(6)}줄  ${f}`);
    if (hard.length > 12) console.log(`  … 외 ${hard.length - 12}개`);
  }
  const soft = oversize.length - hard.length;
  if (soft) console.log(`\nsoft(${CFG.soft}줄) 초과 ${soft}개 — 지도에 분할 계획을 적어라`);
  if (todo) console.log(`\n미기입 TODO ${todo}개 — 책임/인터페이스/의존이 비면 지도가 아니다`);

  if (drift) {
    console.log(`\n결과: 드리프트 ${drift}건. 지도를 갱신하라.`);
    return 1;
  }
  if (readFailures || (strict && unknown.length)) return 1;
  console.log(`\n결과: 지도와 실제가 일치.${hard.length ? ` (단, hard 초과 ${hard.length}개는 부채로 남아 있다)` : ""}`);
  return 0;
}

// `- 파일:` 줄만 디스크에서 재생성한다. 산문(책임/인터페이스/의존/금지/부채)은 건드리지 않는다.
// 사람이 파일 목록을 손으로 적으면 틀린다 — 실제로 이 지도를 처음 쓸 때 없는 파일 38개를 적고
// 있는 파일 36개를 빠뜨렸다. 기계가 알 수 있는 것은 기계가 유지한다.
// `- 파일:` 줄이 없는 모듈은 디렉터리 단위 추적이므로 그대로 둔다.
function cmdSync({ counts }) {
  const mapPath = findMapPath(ROOT);
  if (!mapPath) { console.error("MODULE_MAP.md 없음."); return 1; }
  const parsed = parseMap(mapPath);
  if (!parsed) return 1;
  const { lines, modules } = parsed;
  const actual = [...counts.keys()];

  let changed = 0;
  for (const mod of modules) {
    if (!mod.fileLines.length) continue;
    const real = filesOf(mod, actual).sort();
    const listed = real.map(f => `\`${f}\``).join(", ");
    const next = listed ? `- 파일: ${listed}` : "- 파일:";
    if (mod.fileLines.every(i => lines[i] === next)) continue;
    for (const i of mod.fileLines) {
      lines[i] = next;
    }
    changed++;
  }
  if (!changed) { console.log("파일 목록 최신 상태."); return 0; }
  fs.writeFileSync(mapPath, lines.join("\n"), "utf8");
  console.log(`파일 목록 갱신: 모듈 ${changed}개. 산문은 건드리지 않았다 — 새 파일의 책임은 직접 확인하라.`);
  return 0;
}

async function main() {
  const table = { init: cmdInit, check: cmdCheck, stat: cmdStat, sync: cmdSync };
  const fn = Object.hasOwn(table, cmd) ? table[cmd] : null;
  if (!fn) { console.error(`알 수 없는 명령: ${cmd} (init|check|stat|sync)`); return 2; }
  try {
    ROOT = parseOptions(argv.slice(1));
  } catch (error) {
    console.error(`map ${cmd}: ${error.message}\n사용법: map ${cmd} [--root DIR]${cmd === "check" ? " [--recursive] [--strict]" : ""}`);
    return 2;
  }
  try {
    CFG = loadConfig(ROOT);
    classify = loadLangMap();
    isSource = sourceMatcher(classify, CFG.ext);
    IGNORE_RE = CFG.ignore.map(globToRe);
    const inspected = inspectFiles();
    unclassifiedCount = inspected.unknown.length;
    if (recursiveCheck) {
      const { recursive } = await import("./recursive.mjs");
      const result = recursive(ROOT, inspected.maps, inspected.counts, parseMap, cmdCheck);
      return result || readFailures || (strict && unclassifiedCount) ? 1 : 0;
    }
    return cmd !== "check" && readFailures ? 1 : fn(inspected);
  } catch (error) {
    if (error.path) reportReadError(path.relative(ROOT, error.path) || ".", error);
    else console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const result = await main();
  if (cmd === "check" && result === 1) {
    console.error(`검사 실패: 읽기 실패 ${readFailures}건 · 미분류 ${unclassifiedCount}건`);
  }
  process.exit(result);
}
