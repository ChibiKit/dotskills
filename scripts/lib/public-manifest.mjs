/**
 * public-manifest — 공개할 파일의 허용 목록(저장소 루트의 public-manifest)을 읽고 공개판 내용을 만든다.
 *
 * 폴더가 아니라 파일을 하나씩 적는다. 새 파일은 목록에 적기 전까지 공개되지 않는다.
 * 여러 플러그인을 함께 적은 JSON 은 공개하는 플러그인만 남겨 내보낸다.
 * package.json 에서는 이 목록이 있어야 도는 privacy-gate 명령을 뺀다. 공개판에는 목록이 없다.
 */
import fs from "node:fs";
import path from "node:path";

export const MANIFEST = "public-manifest";

export function readPublicPaths(root) {
  const seen = new Set();
  return fs.readFileSync(path.join(root, MANIFEST), "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).map((file) => {
    if (path.posix.isAbsolute(file) || file.includes("\\") || file.split("/").includes("..") || /[*?]/.test(file)) throw new Error(`${MANIFEST}: 저장소 기준 파일 경로만 적을 수 있습니다: ${file}`);
    if (seen.has(file)) throw new Error(`${MANIFEST}: 두 번 적혀 있습니다: ${file}`);
    seen.add(file);
    return file;
  });
}

const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

/** 비공개 플러그인과 비공개 명령을 뺀 내용. 거를 것이 없는 파일은 null. */
function filtered(file, data, publicNames) {
  if (file === ".claude-plugin/marketplace.json") {
    const value = JSON.parse(data);
    return json({ ...value, plugins: value.plugins.filter((plugin) => publicNames.has(plugin.name)) });
  }
  if (file === "skill-placement.json") return json(Object.fromEntries(Object.entries(JSON.parse(data)).filter(([name]) => publicNames.has(name))));
  if (file === "package.json") {
    const value = JSON.parse(data);
    delete value.scripts?.["privacy-gate"];
    return json(value);
  }
  return null;
}

/** 공개판의 { file, data }. 목록에 있는데 없는 파일은 오류다. */
export function publicFiles(root, paths = readPublicPaths(root)) {
  const names = new Set(paths.filter((file) => file.endsWith("/dotskills.plugin.json")).map((file) => path.posix.basename(path.posix.dirname(file))));
  return paths.map((file) => {
    const full = path.join(root, ...file.split("/"));
    if (!fs.lstatSync(full).isFile()) throw new Error(`${MANIFEST}: 파일이 아닙니다: ${file}`);
    const data = fs.readFileSync(full);
    return { file, data: filtered(file, data, names) ?? data };
  });
}
