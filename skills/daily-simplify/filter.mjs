// Empty stdout means the scheduler must not start a model. Never print source or log text.
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { posix as path } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { ci: { type: "string" }, bench: { type: "string" } } });
const git = (...args) => execFileSync("git", ["--no-optional-locks", "-c", "core.quotePath=false", ...args],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } });
const hits = new Map();
function add(kind, location, key = location) {
  if (!hits.has(kind)) hits.set(kind, new Map());
  const group = hits.get(kind);
  if (!group.has(key)) group.set(key, location);
}

async function scan(file, label, patterns) {
  if (!file) return;
  let n = 0;
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    n++;
    for (const [kind, pattern] of patterns) if (pattern.test(line)) add(kind, label + ":" + n);
  }
}
await scan(values.ci, "ci", [
  ["crash", /\b(?:panic(?:ked)?|segfault|SIGSEGV|AddressSanitizer|crash(?:ed)?)\b/i],
  ["flaky", /^\s*(?:\[?(?:\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?\]?\s+)?(?:not ok\b|(?:---\s+)?FAIL(?:ED)?\b|test (?:result:|.+? \.\.\.)\s+FAILED\b)|\b(?:flaky|retrying|timed out)\b/i],
]);
await scan(values.bench, "bench", [
  ["CI", /(?:duration|latency|build time|CI time).*(?:regress|slower|over budget|회귀)/i],
  ["bundle", /(?:bundle|번들).*(?:regress|larger|over budget|증가)/i],
]);

// Compare the last day with its starting revision. Ignore uncommitted work and new modules.
const head = git("rev-parse", "--verify", "HEAD").trim();
const base = git("rev-list", "--first-parent", "-1", "--before=1 day ago", head).trim()
  || git("rev-list", "--first-parent", "--max-parents=0", head).trim();
const diff = (...args) => git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, head, ...args);
const blob = (rev, file) => git("cat-file", "blob", rev + ":" + file);

// A rewritten list often removes an entire line and puts every path back in a new order.
function mapPaths(text) {
  const paths = new Set();
  const looksLikePath = /\/|\.[\w-]+$/;
  let dir = ".", fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const section = line.match(/^###\s+`([^`]+)`/);
    if (section) {
      dir = path.normalize(section[1].replace(/\/(?:\*\*)?$/, ""));
      if (looksLikePath.test(section[1])) paths.add(dir);
      continue;
    }
    const list = line.match(/^\s*[-*]\s*(?:파일|files?)\s*:\s*(.*)$/i);
    const entry = line.match(/^\s*[-*]\s+`?([\w./-]+)`?(?:\s|$)/u);
    if (entry && looksLikePath.test(entry[1])) paths.add(path.join(dir, entry[1]));
    if (list) for (const [, name] of list[1].replace(/\([^)]*\)/g, "").matchAll(/`([^`]+)`/g)) {
      const file = name.split("(")[0].trim();
      if (looksLikePath.test(file)) paths.add(path.join(dir, file));
    }
  }
  return paths;
}

// Only a removed, statically resolvable edge can leave a module behind. A changed
// export signature or a vanished definition alone says nothing about dead code.
const js = /\.[cm]?[jt]sx?$/;
const candidates = new Map();
let sources;
function removedEdge(file, line, current) {
  let choices;
  if (js.test(file)) {
    const match = line.match(/^(?:(?:import|export)\s+(?:.*?\bfrom\s*)?|(?:(?:const|let|var)\s+.+?=\s*)?require\(\s*)["'](\.{1,2}\/[\w./-]+)["']/);
    if (!match) return;
    const target = path.join(path.dirname(file), match[1]);
    const stem = target.replace(js, "");
    choices = [stem, stem + "/index"].flatMap(p =>
      ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"].map(ext => p + "." + ext));
  } else if (file.endsWith(".rs")) {
    const match = line.match(/^(?:pub\s+)?use\s+(crate|super|self)::(\w+)::/);
    if (!match) return;
    const [, scope, name] = match;
    const parent = path.dirname(file);
    const here = /^(?:lib|main|mod)\.rs$/.test(path.basename(file)) ? parent : file.slice(0, -3);
    const dir = scope === "self" ? here : scope === "super" ? path.dirname(here)
      : file.match(/^(.*?src)\//)?.[1];
    if (!dir) return;
    choices = [path.join(dir, name + ".rs"), path.join(dir, name, "mod.rs")];
  } else return;
  sources ??= new Set(git("ls-tree", "-r", "--name-only", "-z", head).split("\0"));
  const found = choices.filter(p => sources.has(p));
  if (found.length !== 1 || found[0] === file) return;
  const target = found[0];
  const name = path.basename(target, path.extname(target));
  const stem = /^(?:index|mod)$/.test(name) ? path.basename(path.dirname(target)) : name;
  if (!stem || stem === "." || /^(?:lib|main)$/.test(stem) || current().includes(stem)) return;
  candidates.set(target, stem);
}

// git grep reads the pinned tree, including unchanged consumers and new barrels.
// A name hit also covers Rust mod declarations and imports with a different suffix.
function grep(...args) {
  try { return git("grep", "--no-textconv", "-I", ...args); }
  catch (error) { if (error.status === 1) return null; throw error; }
}

let globs;
function discoveredByGlob(file) {
  if (!globs) {
    const patterns = grep("--no-line-number", "--no-column", "-h", "-o", "-E", String.raw`["'][^"'[:space:]]*[*][^"'[:space:]]*["']`, head, "--",
      "*.json", "*.toml", "*.yaml", "*.yml", "*.[cm]js", "*.js", "*.ts", "*.mts", "*.cts") ?? "";
    globs = new Set(patterns.split("\n").filter(p => /[./]/.test(p)).map(p => p.slice(1, -1).replace(/^\.\//, "")));
  }
  for (const glob of globs) {
    const pattern = "**/" + glob;
    try { if (pattern.length <= 65_536 && path.matchesGlob(file, pattern)) return true; }
    catch { /* Ignore this invalid pattern and check the rest. */ }
  }
  return false;
}

function referenced(file, names) {
  return grep("-q", "-F", ...names.flatMap(name => ["-e", name]),
    head, "--", ":(exclude,literal)" + file, ":(exclude,glob)**/*.md") !== null;
}

function checkCandidates() {
  if (!candidates.size) return;
  const added = new Set(diff("--name-only", "--diff-filter=A", "-z").split("\0"));
  for (const [file, stem] of candidates) {
    if (added.has(file) || /(?:^|\/)(?:__tests__|tests?|specs?|benches|examples|bin)\/|\.(?:test|spec|d)\./i.test(file)) continue;
    if (referenced(file, [stem])) continue;
    const source = blob(head, file);
    const declarations = source.matchAll(/^\s*(?:export|pub)\s+(?:(?:async|default)\s+)*(?:const|let|var|function|class|interface|type|fn|struct|enum|trait)\s+(\w+)/gm);
    const symbols = [...declarations].map(m => m[1]);
    if (!symbols.length || referenced(file, symbols)) continue;
    if (!discoveredByGlob(file)) add("unused?", file);
  }
}

// Compare adjacent statements in one added hunk. Keep the operand text and
// branch context intact. Repeated copies share the first pair of locations.
const blocks = new Map();
function compareBlock(file, lines) {
  const language = path.extname(file).replace(/^\.[cm]?([jt]s)x?$/, "$1");
  let previous, guard;
  for (const line of lines) {
    const text = line.trim();
    if (!text) { previous = guard = null; continue; }
    if (/^(?:\/\/|#|\/\*|\*)/.test(text)) continue;
    if (/^(?:if|else|match|switch|for|while)\b.*[{:]\s*$/.test(text)) {
      guard = text;
      previous = null;
      continue;
    }
    if (!/^(?:return|throw|if|let|var|const|raise)\b|^[\w.]+\s*(?:=|\()/.test(text) || /[({,=]$/.test(text)) {
      previous = guard = null;
      continue;
    }
    if (previous && /^(?:return|throw|if|raise)\b/.test(text)) {
      const key = JSON.stringify([language, guard, previous, text]);
      const first = blocks.get(key);
      if (!first) blocks.set(key, file);
      else if (first !== file) add("duplicate?", first + " / " + file, key);
      previous = null;
    } else previous = text;
  }
}

if (base) {
  const files = diff("--name-only", "--diff-filter=M", "-z").split("\0").filter(Boolean);
  for (const file of files) {
    const rules = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI|SKILL|RULES?)\.md$/i.test(file);
    const map = /(?:^|\/)MODULE_MAP\.md$/.test(file);
    if (!rules && !map && !/\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|swift|cpp|cs|rb)$/.test(file)) continue;
    const spec = ":(literal)" + file;
    if (rules) {
      const [plus, minus] = diff("--numstat", "--", spec).split("\t").map(Number);
      if (plus > minus) add("rules", file + " +" + (plus - minus));
      continue;
    }
    if (map) {
      const current = mapPaths(blob(head, file));
      if ([...mapPaths(blob(base, file))].some(p => !current.has(p))) add("docs", file);
      continue;
    }
    let added = [], source;
    const current = () => source ??= blob(head, file);
    for (const line of diff("-U0", "--", spec).split("\n")) {
      if (line.startsWith("@@ ")) { compareBlock(file, added); added = []; }
      if (!/^[+-]/.test(line) || /^(?:--- a\/|\+\+\+ b\/)/.test(line)) continue;
      if (/feature[_-]?flag|experiment|rollout|isEnabled\(/i.test(line)) add("flag", file);
      if (line[0] === "-") removedEdge(file, line.slice(1).trim(), current);
      else added.push(line.slice(1));
    }
    compareBlock(file, added);
  }
  checkCandidates();
}
if (hits.size) {
  const rows = [...hits].map(([kind, group]) => ({ kind, count: group.size, first: group.values().next().value }));
  console.log(JSON.stringify(rows));
}
