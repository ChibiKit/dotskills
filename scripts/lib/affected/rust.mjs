/** rust — cargo metadata 로 크레이트를 찾고, 크레이트마다 라이브러리 노드와 시험 노드를 그래프에 넣는다. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createTempDir, removeTempDir } from "../tmp-cleanup.mjs";
import { PROJECT_DOC, dirOf, join } from "./graph.mjs";
import { utf8 } from "./git.mjs";

const isManifest = (file) => path.posix.basename(file) === "Cargo.toml";
/** cargo 가 파일이 있는지 보고 스스로 찾는 대상. 내용은 읽지 않아 빈 파일이면 된다. */
const INFERRED = /(?:^|\/)(?:src\/(?:lib|main)|build)\.rs$|(?:^|\/)(?:src\/bin|tests|examples|benches)\/.*\.rs$/;
const TEST_ONLY = /^(?:tests|benches|examples)\//;

/** 매니페스트만 임시 폴더에 풀어 cargo 에 묻는다. 비교할 커밋이 체크아웃돼 있지 않아도 되고, 작업 폴더에 아무것도 쓰지 않는다. */
function metadata(manifests, sources) {
  const root = createTempDir("dotskills-affected-");
  try {
    const put = (file, data) => { const to = path.toNamespacedPath(path.join(root, ...file.split("/"))); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, data); };
    for (const [file, data] of manifests) put(file, data);
    for (const file of sources) put(file, "");
    const real = fs.realpathSync.native(root), seen = new Set(), packages = [];
    const relative = (full) => { const rel = path.relative(real, fs.realpathSync.native(full)).split(path.sep).join("/"); return rel === ".." || rel.startsWith("../") || path.isAbsolute(rel) ? null : rel; };
    for (const file of [...manifests.keys()].sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1))) {
      if (seen.has(file)) continue;
      const result = JSON.parse(utf8(execFileSync("cargo", ["metadata", "--no-deps", "--offline", "--format-version", "1", "--manifest-path", path.join(real, ...file.split("/"))],
        { cwd: real, maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, windowsHide: true })));
      const workspace = relative(result.workspace_root);
      seen.add(file);
      for (const item of result.packages) {
        const manifest = relative(item.manifest_path);
        if (packages.some((known) => known.manifest === manifest)) continue;
        seen.add(manifest);
        packages.push({
          manifest, workspace, name: item.name, dir: dirOf(manifest),
          native: item.targets.some((target) => target.crate_types.includes("cdylib")),
          targets: item.targets.map((target) => ({ file: path.relative(real, target.src_path).split(path.sep).join("/"), test: target.kind.every((kind) => ["test", "bench", "example"].includes(kind)) })),
          dependencies: item.dependencies.map(({ name, kind, path: at }) => ({ name, dev: kind === "dev", dir: at ? relative(at) : null })),
        });
      }
    }
    return packages;
  } finally { removeTempDir(root); }
}

/** @returns {{ units: {node, target, workspace}[], owner: (file: string) => string|undefined, native: string[] }} */
export function addRust({ graph, files, read, present, otherManifests }) {
  const manifests = files.all.filter((file) => isManifest(file) && present.has(file));
  if (!manifests.length) return { units: [], owner: () => undefined, native: [] };
  const texts = new Map(manifests.map((file) => [file, utf8(read(file))]));
  const packages = metadata(texts, files.all.filter((file) => INFERRED.test(file) && present.has(file)));
  const lib = (item) => `crate ${item.name} (${item.dir || "."})`, test = (item) => `tests of ${lib(item)}`;
  for (const item of packages) {
    graph.add(test(item), lib(item), "crate");
    for (const need of item.dependencies) {
      // 경로가 없는 의존도 [patch] 로 저장소 안 크레이트가 될 수 있어 이름이 같으면 잇는다.
      for (const other of packages) if (need.dir === null ? other.name === need.name : other.dir === need.dir) graph.add(need.dev ? test(item) : lib(item), lib(other), need.dev ? "dev-dependency" : "dependency");
    }
  }
  const byDir = new Map(packages.map((item) => [item.dir, item]));
  const owner = (file) => {
    for (let dir = dirOf(file); ; dir = dirOf(dir)) {
      const item = byDir.get(dir);
      if (item) {
        const inside = dir ? file.slice(dir.length + 1) : file, shared = !dir || otherManifests.has(dir);
        // 저장소 루트나 다른 언어와 함께 쓰는 폴더에서는 Rust 가 쓰는 것이 분명한 파일만 크레이트의 것이다.
        const mine = file.endsWith(".rs") || !shared || (/^(?:src|tests|benches|examples)\//.test(inside) && !/\.(?:[cm]?[jt]sx?|py)$/.test(file));
        return mine ? (TEST_ONLY.test(inside) ? test(item) : lib(item)) : undefined;
      }
      if (!dir || (otherManifests.has(dir) && !file.endsWith(".rs"))) return undefined;
    }
  };
  for (const file of files.all) { const node = owner(file); if (node) graph.add(node, file, "crate source"); }
  for (const item of packages) for (const target of item.targets) for (const file of files.exact(join("", target.file))) graph.add(target.test ? test(item) : lib(item), file, "crate target");
  for (const file of files.all) {
    if (!file.endsWith(".rs") || !present.has(file)) continue;
    let home = dirOf(file);
    while (home && !byDir.has(home)) home = dirOf(home);
    // 따옴표의 짝을 맞추지 않고 양쪽을 모두 본다. include_str! 과 시험이 여는 파일을 빠뜨리지 않는다.
    for (const part of utf8(read(file)).split('"')) if (part && !part.includes("\n")) for (const [to, via] of files.mentioned(file, part)) {
      if (part.includes("/") || !PROJECT_DOC.test(to) || home === dirOf(to)) graph.add(file, to, via);
    }
  }
  return { units: packages.map((item) => ({ node: test(item), target: item.name, workspace: item.workspace })), owner, native: packages.filter((item) => item.native).map(lib) };
}
