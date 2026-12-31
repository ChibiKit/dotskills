/** plan — 변경 파일에서 실행할 시험을 정한다. 영향을 확신할 수 없는 변경이 하나라도 있으면 전체를 고른다. */
import path from "node:path";
import { isRevision, openGit, openSnapshot, readChanges } from "./git.mjs";
import { Files, Graph, dirOf } from "./graph.mjs";
import { addJs, isHelper, isJs, isSupport } from "./js.mjs";
import { addPython, isPythonTest } from "./python.mjs";
import { addRust } from "./rust.mjs";

const SHARED_NAME = new RegExp(`^(?:${[
  "Cargo\\.(?:toml|lock)", "rust-toolchain(?:\\.toml)?", "\\.?(?:clippy|rustfmt)\\.toml",
  "package\\.json", "package-lock\\.json", "npm-shrinkwrap\\.json", "pnpm-(?:lock|workspace)\\.yaml", "yarn\\.lock", "bun\\.lockb?", "deno\\.jsonc?", "[tj]sconfig.*\\.json",
  "(?:vite|vitest|jest|playwright|babel)\\.(?:config|workspace|setup)\\..+", "\\.babelrc.*", "\\.swcrc", "\\.npmrc", "\\.nvmrc", "\\.node-version", "(?:turbo|nx|lerna)\\.json",
  "conftest\\.py", "pyproject\\.toml", "pytest\\.ini", "\\.pytest\\.ini", "setup\\.(?:cfg|py)", "tox\\.ini", "requirements.*\\.(?:txt|in)", "Pipfile(?:\\.lock)?", "(?:poetry|uv)\\.lock", "\\.python-version",
].join("|")})$`, "i");
const SHARED_PATH = /^\.github\/(?:workflows|actions)\/|(?:^|\/)\.cargo\/|(?:^|\/)requirements\/[^/]+\.(?:txt|in)$/i;
const DOCS = /\.(?:md|markdown|rst|adoc)$|(?:^|\/)(?:LICEN[CS]E|NOTICE|CHANGELOG|AUTHORS|CONTRIBUTORS|COPYING)(?:[.-][\w-]+)?$|^docs?\/.*\.(?:png|jpe?g|gif|svg|webp|txt)$/i;
const FIXTURE = /(?:^|\/)(?:fixtures?|__fixtures__)\//;
const CONTENT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|pyi?|rs)$|(?:^|\/)(?:Cargo\.toml|package\.json)$/;
/** JS 가 모듈로 불러올 수 있는 JS 아닌 파일. */
const MODULE_DATA = /\.(?:json|node|wasm)$/;
const LANGUAGES = ["rust", "js", "python"];

/** 앞에 있는 사유가 reason 이 된다. */
const REASONS = ["git_diff_failed", "graph_unreadable", "shared_config_changed", "dynamic_import", "unknown_change"];

const result = (values) => ({ mode: "full", reason: "", changedFiles: [], affected: { rust: [], js: [], python: [] }, commands: [], skippedUnits: 0, totalUnits: null, skipRatio: 0, details: [], ...values });
const message = (error) => (String(error.stderr ?? "").trim() || error.message).split("\n")[0];

export function planAffected({ root, base, head, explain = false }) {
  for (const ref of [base, head]) if (ref !== undefined && !isRevision(ref)) throw new TypeError("invalid revision");
  let repo, range;
  try { repo = openGit(root); range = readChanges(repo, { base, head }); }
  catch (error) { return result({ reason: "git_diff_failed", details: [{ code: "git_diff_failed", why: message(error) }] }); }
  const { changes } = range, changedFiles = changes.map(({ file }) => file);
  const details = [], stop = (code, why, file) => details.push({ code, ...(file === undefined ? {} : { file }), why });

  const graph = new Graph(), built = {};
  let files, rust, js, python;
  try {
    const snapshot = openSnapshot(repo, range.head);
    files = new Files([...new Set([...snapshot.files, ...changedFiles])]);
    const contents = snapshot.read(snapshot.files.filter((file) => CONTENT.test(file) && !/(?:^|\/)node_modules\//.test(file)));
    const read = (file) => { if (!contents.has(file)) throw new Error(`cannot read ${file}`); return contents.get(file); };
    const otherManifests = new Set(snapshot.files.filter((file) => /^(?:package\.json|pyproject\.toml|setup\.py)$/.test(path.posix.basename(file))).map(dirOf));
    const input = { graph, files, read, present: new Set(snapshot.files), otherManifests };
    for (const [name, build] of [["rust", () => { rust = addRust(input); return rust; }], ["python", () => { python = addPython(input); return python; }], ["js", () => { js = addJs(input); return js; }]]) {
      try { built[name] = build().units; } catch (error) { stop("graph_unreadable", `${name}: ${message(error)}`); }
    }
    // 링크를 거친 import 는 따라가지 않으므로, 소스일 수 있는 링크가 있으면 그래프를 믿지 않는다.
    const link = snapshot.links.find((file) => !DOCS.test(file));
    if (link && changes.some(({ file }) => !DOCS.test(file))) stop("graph_unreadable", "symbolic links and submodules are not followed", link);
  } catch (error) { stop("graph_unreadable", message(error)); }

  const unreadable = details.length > 0;
  const units = LANGUAGES.flatMap((language) => (built[language] ?? []).map((unit) => ({ ...unit, language })).sort((a, b) => (a.target < b.target ? -1 : 1)));
  const chosen = new Map();
  if (!unreadable) {
    const isTest = (file) => js.isTest(file) || isPythonTest(file);
    const pick = (start, from) => {
      const { nodes, trail } = graph.reach(start);
      let count = 0;
      for (const unit of units) if (nodes.has(unit.node)) {
        const steps = from ? [from, ...trail(unit.node).map((step, i) => (i ? step : { ...step, via: "unresolved import" }))] : trail(unit.node);
        if (!chosen.has(unit) || steps.length < chosen.get(unit).length) chosen.set(unit, steps);
        count++;
      }
      return { nodes, count };
    };
    for (const { file, deleted, special } of changes) {
      const doc = DOCS.test(file) && !FIXTURE.test(file);
      if (special) { stop("unknown_change", "symbolic link, submodule or unmerged file", file); continue; }
      if (SHARED_NAME.test(path.posix.basename(file)) || SHARED_PATH.test(file)) { stop("shared_config_changed", "shared configuration", file); continue; }
      const { nodes, count } = pick(file);
      // 계산한 이름은 어느 모듈이든 가리킬 수 있다. JS 모듈이나 그것이 읽는 파일이 바뀌면 그래프를 믿지 않는다.
      if (js.dynamic.size && [...nodes.keys()].some((node) => isJs(node) || MODULE_DATA.test(node))) {
        stop("dynamic_import", `${[...nodes.keys()].find((node) => js.dynamic.has(node)) ?? [...js.dynamic][0]} loads a module by a computed name`, file);
        continue;
      }
      const setup = (reached) => [...js.shared].find((item) => reached.has(item)), shared = setup(nodes);
      if (shared) { stop("shared_config_changed", `used by the test setup ${shared}`, file); continue; }
      if (doc || (deleted && isTest(file) && !isHelper(file) && !count)) continue;
      if (!rust.owner(file) && !file.endsWith(".py") && isSupport(file) && (!js.isTest(file) || isHelper(file))) { stop("shared_config_changed", "shared test helper or fixture", file); continue; }
      const native = rust.native.find((node) => nodes.has(node));
      if (native && units.some((unit) => unit.language !== "rust")) { stop("unknown_change", `${native} is loaded by other languages`, file); continue; }
      if (!count) { stop("unknown_change", "no test is known to cover this file", file); continue; }
      // 찾지 못한 모듈은 같은 언어의 것이다. 아무도 부르지 않는 시험 파일은 아니라고 본다.
      if (isTest(file) && !graph.dependents(file).size) continue;
      const loads = isJs(file) || file.endsWith(".json") ? isJs : (node) => file.endsWith(".py") && node.endsWith(".py");
      for (const node of graph.opaque) if (loads(node)) {
        const config = setup(pick(node, { node: file, via: "changed" }).nodes);
        if (config) { stop("shared_config_changed", `the test setup ${config} imports a module that was not found`, file); break; }
      }
    }
  }

  const total = unreadable ? null : units.length;
  const full = details.length > 0;
  const selected = full ? units : units.filter((unit) => chosen.has(unit));
  const affected = Object.fromEntries(LANGUAGES.map((language) => [language, selected.filter((unit) => unit.language === language)
    .map((unit) => ({ target: unit.target, ...(explain ? { trail: chosen.get(unit) ?? [] } : {}) }))]));
  const skipped = full ? 0 : total - selected.length;
  return result({
    mode: full ? "full" : selected.length ? "affected" : "none",
    reason: full ? REASONS.find((code) => details.some((item) => item.code === code)) : !changes.length ? "no_changes" : changes.every(({ file }) => DOCS.test(file)) && !selected.length ? "docs_only" : "scoped",
    changedFiles, affected, commands: commands({ full, selected, units, rust, js, unreadable }),
    skippedUnits: skipped, totalUnits: total, skipRatio: total ? Number((skipped / total).toFixed(4)) : 0, details,
  });
}

function commands({ full, selected, units, rust, js, unreadable }) {
  if (unreadable) return [];
  const of = (language) => selected.filter((unit) => unit.language === language);
  const python = of("python"), crates = Map.groupBy(of("rust"), (unit) => unit.workspace ?? "");
  return [
    ...[...crates].map(([workspace, list]) => ({ cwd: workspace || ".", argv: ["cargo", "test", ...(full ? ["--workspace"] : list.flatMap((unit) => ["-p", unit.target]))] })),
    ...(full ? js.all() : js.commands(of("js").map((unit) => unit.target))),
    ...(python.length ? [{ cwd: ".", argv: ["python", "-m", "pytest", ...(full ? [] : python.map((unit) => unit.target))] }] : []),
  ];
}
