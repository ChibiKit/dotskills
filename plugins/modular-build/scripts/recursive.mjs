// Check map reachability and optional snapshots against source headers.
import fs from "node:fs";
import path from "node:path";

export function intent(file, src) {
  const rust = /\.rs$/i.test(file), python = /\.pyi?$/i.test(file);
  const lines = src.split(/\r?\n/).map(s => s.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.startsWith("#!")) continue;
    if (rust) {
      if (!line.startsWith("//!")) return "";
      const text = line.slice(3).trim();
      if (text) return text;
      continue;
    }
    if (python) {
      if (line.startsWith("#")) continue;
      const start = line.match(/^[rRuU]?("""|''')/);
      if (!start) return "";
      return lines.slice(i).join("\n").slice(start[0].length).split(start[1])[0].trim().split("\n")[0];
    }
    if (/^["']use (strict|client|server)["'];?$/.test(line)) continue;
    if (line.startsWith("//")) {
      const text = line.slice(2).trim();
      if (!text || /^(?:eslint|@(?:no)?flow|@ts-|biome-|\/\s*<reference)/.test(text)) continue;
      return text;
    }
    if (!line.startsWith("/*")) return "";
    const doc = line.startsWith("/**");
    let part = line.slice(2);
    while (true) {
      const text = part.split("*/")[0].replace(/^\*+/, "").trim();
      if (doc && text) return text;
      if (part.includes("*/")) break;
      if (++i >= lines.length) return "";
      part = lines[i];
    }
  }
  return "";
}

export function recursive(root, maps, sources, parse, check) {
  const main = maps.has("MODULE_MAP.md") ? "MODULE_MAP.md" : "docs/MODULE_MAP.md";
  const edges = new Map();
  let failures = 0;
  function fail(file, message) {
    console.log(file + " — " + message);
    failures++;
  }
  if (!maps.has(main)) fail("MODULE_MAP.md", "missing root map");
  for (const file of maps) {
    const folder = path.posix.dirname(file);
    const prefix = file === main || folder === "." ? "" : folder + "/";
    const parsed = parse(path.join(root, file));
    if (!parsed) { failures++; continue; }
    const links = new Set();
    edges.set(file, links);
    for (const line of parsed.content) {
      const prose = line.replace(/(`+).*?\1/g, "");
      for (const [, link] of prose.matchAll(/(?:\]\(\s*|^\s*\[[^\]]+\]:\s*)<?([^\s)#>]*MODULE_MAP\.md)(?=[>#\s)]|$)/g)) {
        if (/^[a-z]+:\/\//i.test(link)) continue;
        const target = path.posix.normalize(folder + "/" + link);
        if (!maps.has(target) || link.startsWith("/")) fail(file, "broken link " + link);
        else links.add(target);
      }
    }
    const local = new Map();
    for (const [name, count] of sources) {
      if (!name.startsWith(prefix)) continue;
      const rel = name.slice(prefix.length);
      const dir = path.posix.dirname(rel);
      const listed = parsed.modules.some(m => m.dir === dir || (m.deep && dir.startsWith(m.dir + "/")));
      // A child map may own a subtree without duplicating its entries in the parent.
      const delegated = !listed && [...maps].some(other => {
        const child = path.posix.dirname(other) + "/";
        return other !== file && other !== main && child.startsWith(prefix) && name.startsWith(child);
      });
      if (!delegated) local.set(rel, count);
    }
    const safe = [];
    for (const mod of parsed.modules) {
      if (mod.dir.split(/[\\/]/).includes("..") || path.isAbsolute(mod.dir)) {
        fail(file, "invalid directory " + mod.dir);
        continue;
      }
      safe.push(mod);
      for (const [name, expected] of mod.intents) {
        const rel = path.posix.join(mod.dir, name);
        if (!local.has(rel) || (mod.fileLines.length && !mod.files.includes(name))) {
          fail(file, "missing entry " + rel);
          continue;
        }
        const actual = intent(rel, fs.readFileSync(path.join(root, prefix, rel), "utf8"));
        if (!actual || actual !== expected) fail(file, rel + " intent mismatch, source = " + (actual || "(missing)"));
      }
    }
    failures += check({ counts: local, unknown: [] }, path.join(root, file),
      { ...parsed, modules: safe }, path.join(root, prefix));
  }
  const reached = new Set([main]);
  for (const file of reached) for (const link of edges.get(file) ?? []) reached.add(link);
  for (const file of maps) if (!reached.has(file)) fail(file, "missing link from root");
  console.log("recursive maps=" + maps.size + " failures=" + failures);
  return failures ? 1 : 0;
}
