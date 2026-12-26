// Empty stdout means the scheduler must not start a model. Never print source or log text.
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { ci: { type: "string" }, bench: { type: "string" } } });
const git = (...args) => execFileSync("git", ["--no-optional-locks", "-c", "core.quotePath=false", ...args],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } });
const hits = new Map();
function add(kind, location) {
  if (!hits.has(kind)) hits.set(kind, new Set());
  hits.get(kind).add(location);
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
const base = git("rev-list", "--first-parent", "-1", "--before=1 day ago", "HEAD").trim()
  || git("rev-list", "--first-parent", "--max-parents=0", "HEAD").trim();
const diff = (...args) => git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, "HEAD", ...args);
if (base) {
  const files = diff("--name-only", "--diff-filter=M", "-z").split("\0").filter(Boolean);
  const bodies = new Map();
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
    const patch = diff("-U0", "--", spec);
    for (const line of patch.split("\n")) {
      if (!/^[+-]/.test(line) || /^(?:--- a\/|\+\+\+ b\/)/.test(line)) continue;
      if (map) {
        if (line.startsWith("-")) add("unused?", file);
        continue;
      }
      if (/feature[_-]?flag|experiment|rollout|isEnabled\(/i.test(line)) add("flag", file);
      if (/^-\s*(?:import |use |export |.*require\()/.test(line)) add("unused?", file);
      if (!/^\+\s*(?:return |throw |if\s*\()/.test(line)) continue;
      const body = line.slice(1).trim();
      if (bodies.has(body) && bodies.get(body) !== file) add("duplicate?", bodies.get(body) + " / " + file);
      else bodies.set(body, file);
    }
  }
}
if (hits.size) {
  const rows = [...hits].map(([kind, set]) => ({ kind, count: set.size, first: [...set][0] }));
  console.log(JSON.stringify(rows));
}
