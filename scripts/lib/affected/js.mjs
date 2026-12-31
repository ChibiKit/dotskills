/** js — JS·TS 파일의 정적 import·require 와 문자열로 적은 경로를 그래프에 넣고, 시험 파일을 고른다. */
import { builtinModules } from "node:module";
import path from "node:path";
import { FOLDER, PROJECT_DOC, dirOf, join } from "./graph.mjs";
import { utf8 } from "./git.mjs";
import { scanJs } from "./lex.mjs";

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
export const isJs = (file) => SOURCE.test(file) && !/(?:^|\/)node_modules\//.test(file);
const SUPPORT = /(?:^|\/)(?:fixtures?|__fixtures__|__mocks__|helpers?|support|(?:test|testing)[-_](?:utils?|helpers?))\//;
const TEST_DIR = /(?:^|\/)(?:tests?|__tests__)\//;
const TEST_NAME = /[.](?:test|spec)\.[cm]?[jt]sx?$/;
/** Node 시험 실행기만 찾는 이름: test.js, test-*.js, *-test.js, *_test.js. */
const NODE_NAME = /(?:^|\/)(?:test|test-[^/]*|[^/]*[-_]test)\.[cm]?[jt]sx?$/;
export const isSupport = (file) => SUPPORT.test(file) || TEST_DIR.test(file);
/** 도우미 폴더에 있고 시험 이름이 아닌 파일. 시험으로 돌리더라도, 바뀌면 전체를 고른다. */
export const isHelper = (file) => SUPPORT.test(file) && !TEST_NAME.test(file) && !NODE_NAME.test(file);
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".json", ".vue", ".svelte", ".astro"];
const BUILTIN = new Set(builtinModules);

const unescape = (text) => (text.includes("\\") ? JSON.parse(`"${text.replace(/\\'/g, "'")}"`) : text);
const leaves = (value) => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(leaves) : []);

/** 확장자·index·TS 의 .js 표기를 붙여 볼 수 있는 모든 파일. 여럿이 있으면 모두 의존으로 본다. */
function candidates(files, base) {
  if (base === null) return [];
  const bases = [base, ...(/\.[cm]?jsx?$/.test(base) ? [base.replace(/(\.[cm]?)js(x?)$/, "$1ts$2"), base.replace(/\.jsx?$/, ".tsx")] : [])];
  return [...new Set([...bases.flatMap((item) => EXTENSIONS.flatMap((extension) => files.exact(item + extension))), ...EXTENSIONS.slice(1).flatMap((extension) => files.exact(join(base, `index${extension}`)))])];
}

/** path.join·path.resolve 의 인자는 한 경로로 묶고, 나머지 문자열은 따로 돌려준다. */
function joins({ code, bare, strings }) {
  const calls = [], used = [];
  for (const match of bare.matchAll(/\b(?:join|resolve)\s*\(/g)) {
    const parts = [];
    let depth = 1, from = match.index + match[0].length, at = from;
    const push = () => {
      const literal = /^\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1\s*$/.exec(code.slice(from, at));
      if (literal && !literal[2].includes("${")) { parts.push(literal[2]); used.push([from, at]); } else if (code.slice(from, at).trim()) parts.push(null);
    };
    for (; at < bare.length; at++) {
      if (/[([{]/.test(bare[at])) depth++;
      else if (/[)\]}]/.test(bare[at])) { if (--depth === 0) break; }
      else if (bare[at] === "," && depth === 1) { push(); from = at + 1; }
    }
    push();
    // 배열의 join(",") 은 경로가 아니다.
    if (parts.some((part) => part !== null && /\w/.test(part))) calls.push(parts);
  }
  const taken = (at) => used.some(([from, to]) => at >= from && at < to);
  return { rest: strings.filter(({ at }) => !taken(at)).map(({ value }) => value), calls };
}

function readPackages(files, read, present) {
  const packages = new Map(), named = new Map(), declared = new Set();
  for (const file of files.all) {
    if (path.posix.basename(file) !== "package.json" || !present.has(file) || /(?:^|\/)node_modules\//.test(file)) continue;
    const json = JSON.parse(utf8(read(file))), dir = dirOf(file);
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error(`${file} is not an object`);
    packages.set(dir, json);
    if (typeof json.name === "string") named.set(json.name, dir);
    for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) for (const [name, range] of Object.entries(json[key] ?? {})) {
      declared.add(name);
      const local = /^(?:file|link|portal):(.+)$/.exec(range)?.[1];
      if (local && join(dir, local) !== null && files.under(join(dir, local)).length) named.set(name, join(dir, local));
    }
  }
  return { packages, named, declared };
}

export function addJs({ graph, files, read, present }) {
  const { packages, named, declared } = readPackages(files, read, present);
  const sources = files.all.filter((file) => isJs(file) && present.has(file));
  const nearest = (file) => { for (let dir = dirOf(file); ; dir = dirOf(dir)) { if (packages.has(dir) || !dir) return dir; } };

  /** 패키지의 입구로 적힌 파일. 빌드 결과를 가리켜 찾을 수 없으면 패키지의 모든 소스. */
  const entries = (dir, value) => {
    const found = leaves(value).map((leaf) => candidates(files, join(dir, leaf)));
    return found.length && found.every((list) => list.length) ? found.flat() : files.under(dir).filter((file) => isJs(file) && !TEST_NAME.test(file));
  };
  const bare = (file, spec) => {
    const own = nearest(file), json = packages.get(own) ?? {};
    if (spec.startsWith("#") && json.imports) return entries(own, json.imports);
    const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"), dir = named.get(name);
    if (dir !== undefined) {
      const target = packages.get(dir) ?? {}, rest = spec.slice(name.length + 1);
      const direct = rest ? [...candidates(files, join(dir, rest)), ...candidates(files, join(dir, `src/${rest}`))] : [];
      return direct.length && !target.exports ? direct : entries(dir, target.exports ?? (rest ? null : [target.main, target.module, target.types, target.browser].some(Boolean) ? [target.main, target.module, target.types, target.browser] : "index"));
    }
    if (spec.startsWith("node:") || spec.startsWith("bun:") || BUILTIN.has(name) || declared.has(name)) return [];
    // tsconfig 의 paths·baseUrl 이나 번들러의 별칭이다. 설정을 해석하지 않고 뒷부분이 같은 파일을 모두 고른다.
    const tails = [spec, spec.slice(spec.indexOf("/") + 1)].filter((tail, i) => i === 0 || spec.includes("/"));
    const found = tails.flatMap((tail) => EXTENSIONS.flatMap((extension) => [...files.endingWith(tail + extension), ...files.endingWith(`${tail}/index${extension}`)]));
    return found.length ? found : null;
  };
  /** 불러올 이름 하나를 잇는다. 어느 파일인지 알 수 없으면 false. */
  const link = (file, raw) => {
    const spec = unescape(raw).replace(/[?].*$/s, "");
    if (!spec || /^(?:data|https?):/.test(spec)) return true;
    const relative = /^\.\.?(?:\/|$)/.test(spec) || spec.startsWith("/");
    const found = relative ? candidates(files, spec.startsWith("/") ? join(nearest(file), spec.slice(1)) : join(dirOf(file), spec)) : bare(file, spec);
    for (const to of found ?? []) graph.add(file, to, "import");
    return relative ? found.length > 0 : found !== null;
  };

  const usesNodeTest = new Set(), dynamic = new Set();
  for (const file of sources) {
    const source = scanJs(utf8(read(file))), { code, bare: skeleton } = source;
    const testing = isSupport(file) || TEST_NAME.test(file) || NODE_NAME.test(file);
    const refer = (to, via, text) => { if (testing || text.includes("/") || !PROJECT_DOC.test(to)) graph.add(file, to, via); };
    let known = true;
    for (const match of code.matchAll(/\b(from|import)\s*(["'])((?:\\.|(?!\2)[^\\\n])+)\2/g)) {
      if (!skeleton.startsWith(match[1], match.index)) continue;
      if (/^(?:node:)?test$/.test(match[3])) usesNodeTest.add(file);
      known = link(file, match[3]) && known;
    }
    for (const match of code.matchAll(/(?<![\w$])(import|require(?:\.resolve)?)(?:\s*\))*\s*(?:\?\.\s*)?\(\s*/g)) {
      if (!skeleton.startsWith(match[1], match.index)) continue;
      const start = match.index + match[0].length, literal = /^(["'`])((?:\\.|(?!\1)[^\\])*)\1\s*(?=[,)])/.exec(code.slice(start));
      if (literal && !(literal[1] === "`" && literal[2].includes("${"))) { if (literal[2] === "node:test") usesNodeTest.add(file); known = link(file, literal[2]) && known; continue; }
      dynamic.add(file);
    }
    const { rest, calls } = joins(source);
    for (const parts of calls) {
      const found = files.joined(parts), text = parts.filter((part) => part !== null).join("/");
      for (const to of found.files) refer(to, "path reference", text);
      for (const to of found.folder) refer(to, FOLDER, text);
    }
    for (const text of rest) {
      for (const [to, via] of files.mentioned(file, text, { folders: testing })) refer(to, via, text);
      // 확장자 없이 적은 상대 경로도 모듈일 수 있다.
      if (/^\.\.?\//.test(text)) for (const to of candidates(files, join(dirOf(file), text))) refer(to, "path reference", text);
    }
    if (!known) graph.opaque.add(file);
  }

  /** node --test 말고 쓰는 시험 실행기. NODE_NAME 을 시험으로 보지 않는다. */
  const otherRunner = (dir) => {
    const json = packages.get(dir) ?? {}, needs = { ...json.dependencies, ...json.devDependencies, ...(packages.get("") ?? {}).devDependencies };
    return ["vitest", "jest"].find((name) => needs[name]);
  };
  // Node 시험 실행기의 탐색 규칙을 도우미 폴더 제외보다 먼저 본다. 누가 불러오는 시험 폴더 파일은 node:test 를 써야 시험이다.
  const nodeRuns = (file) => usesNodeTest.has(file) || !otherRunner(nearest(file));
  const isTest = (file) => isJs(file) && !/\.d\.[cm]?ts$/.test(file) && (TEST_NAME.test(file) || (NODE_NAME.test(file) && nodeRuns(file))
    || (TEST_DIR.test(file) && (usesNodeTest.has(file) || (!graph.dependents(file).size && (!SUPPORT.test(file) || nodeRuns(file))))));
  // 시험 실행기·설정이 부르는 파일은 모든 시험에 영향을 준다.
  const shared = new Set(sources.filter((file) => /^(?:vitest|vite|jest|playwright|babel)\.(?:config|workspace|setup)\./.test(path.posix.basename(file))));
  for (const [dir, json] of packages) for (const [name, script] of Object.entries(json.scripts ?? {})) {
    if (/^(?:pre|post)?test(?::|$)/.test(name) && typeof script === "string") for (const word of script.split(/[\s"'&|;]+/)) for (const file of candidates(files, word ? join(dir, word) : null)) if (isJs(file) && (!isTest(file) || isHelper(file) || (NODE_NAME.test(file) && !usesNodeTest.has(file)))) shared.add(file);
  }
  for (const [dir, json] of packages) for (const leaf of leaves(json.jest)) for (const file of candidates(files, join(dir, leaf.replace("<rootDir>", ".")))) shared.add(file);

  const runner = (dir, targets) => {
    if (targets.every((file) => usesNodeTest.has(dir ? `${dir}/${file}` : file))) return ["node", "--test", ...targets.map((file) => (file.startsWith("-") ? `./${file}` : file))];
    const other = otherRunner(dir);
    return other ? ["npx", "--no-install", other, other === "jest" ? "--runTestsByPath" : "run", ...targets] : ["npm", "test"];
  };
  const commands = (selected) => [...Map.groupBy(selected, nearest)].map(([dir, list]) => ({ cwd: dir || ".", argv: runner(dir, list.map((file) => (dir ? file.slice(dir.length + 1) : file))) }));
  return {
    isTest, shared, dynamic,
    units: sources.filter(isTest).map((file) => ({ node: file, target: file })),
    commands,
    all: () => {
      const scripted = [...packages].filter(([, json]) => json.scripts?.test).map(([dir]) => dir);
      // 어느 test 스크립트도 맡지 않는 시험은 따로 적는다.
      const left = sources.filter((file) => isTest(file) && !scripted.some((dir) => !dir || file.startsWith(`${dir}/`)));
      return [...scripted.map((dir) => ({ cwd: dir || ".", argv: ["npm", "test"] })), ...commands(left)];
    },
  };
}
