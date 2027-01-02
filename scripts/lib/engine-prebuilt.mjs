/**
 * engine-prebuilt — 릴리스에 올린 엔진 실행 파일을 받아 SHA-256 을 맞춰 본다.
 *
 * 해시는 저장소 안 engine/prebuilt.json 에 고정한다. 내려받는 쪽이 준 체크섬은 믿지 않는다.
 * sourceHash 가 지금 엔진 소스와 다르면(고친 체크아웃) 옛 실행 파일을 쓰지 않고 cargo 로 빌드하게 한다.
 *
 *   node scripts/lib/engine-prebuilt.mjs --pin <실행 파일 폴더> --version <vX.Y.Z> --base-url <주소>
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { downloadFile, sha256File, shouldSkipNetworkDownload } from "./gortex-install.mjs";

const OS_NAMES = { win32: "windows", darwin: "darwin", linux: "linux" };
const ARCH_NAMES = { x64: "amd64", arm64: "arm64" };

export function engineAssetName(platform = process.platform, arch = process.arch) {
  const [osName, archName] = [OS_NAMES[platform], ARCH_NAMES[arch]];
  return osName && archName ? `dotskills_${osName}_${archName}${platform === "win32" ? ".exe" : ""}` : null;
}

/** 엔진을 만드는 파일들의 해시. 줄바꿈 변환과 무관하게 같은 값이 나온다. */
export function engineSourceHash(root) {
  const base = path.join(root, "engine"), hash = createHash("sha256");
  const walk = (rel) => {
    const full = path.join(base, rel);
    if (!fs.existsSync(full)) return [];
    return fs.statSync(full).isDirectory() ? fs.readdirSync(full).flatMap((name) => walk(`${rel}/${name}`)) : [rel];
  };
  for (const rel of ["Cargo.toml", "Cargo.lock", "build.rs", "src", "assets", "../scripts/lib/privacy-patterns.json"].flatMap(walk).sort()) {
    hash.update(`${rel}\0`).update(fs.readFileSync(path.join(base, rel), "latin1").replaceAll("\r\n", "\n"), "latin1").update("\0");
  }
  return hash.digest("hex");
}

const pinFile = (root) => path.join(root, "engine", "prebuilt.json");

/** 검증된 실행 파일을 stage 에 놓는다. 쓸 수 없으면 이유를 돌려준다. */
export function fetchPrebuiltEngine({ root, env, stage }) {
  const asset = engineAssetName();
  const pin = fs.existsSync(pinFile(root)) ? JSON.parse(fs.readFileSync(pinFile(root), "utf8")) : { assets: {} };
  const expected = asset && pin.assets[asset];
  if (!expected) return { reason: asset ? "이 판에 맞는 릴리스 실행 파일이 아직 없습니다" : `지원하지 않는 플랫폼입니다(${process.platform}/${process.arch})` };
  if (pin.sourceHash !== engineSourceHash(root)) return { reason: "엔진 소스가 릴리스와 달라 직접 빌드합니다" };
  const base = env.DOTSKILLS_ENGINE_PREBUILT || pin.baseUrl, file = path.join(stage, asset);
  const remote = /^https:\/\//.test(base);
  if (remote && shouldSkipNetworkDownload({ env })) return { reason: "내려받기를 끈 환경입니다" };
  try {
    if (remote) downloadFile(`${base.replace(/\/$/, "")}/${asset}`, file);
    else fs.copyFileSync(path.join(path.resolve(base), asset), file);
  } catch (error) { return { reason: `실행 파일을 받지 못했습니다(${String(error.message).split("\n")[0]})` }; }
  const actual = sha256File(file);
  if (actual !== expected) return { reason: `SHA-256 이 다릅니다(기대 ${expected}, 실제 ${actual})` };
  if (process.platform !== "win32") fs.chmodSync(file, 0o755);
  return { file, version: pin.version, sha256: actual };
}

function pinRelease({ root, dir, version, baseUrl }) {
  if (!/^https:\/\//.test(baseUrl)) throw new Error("--base-url 은 https 주소여야 합니다");
  const assets = Object.fromEntries(fs.readdirSync(dir).filter((name) => /^dotskills_[a-z]+_[a-z0-9]+(\.exe)?$/.test(name)).sort().map((name) => [name, sha256File(path.join(dir, name))]));
  if (!Object.keys(assets).length) throw new Error(`실행 파일이 없습니다: ${dir}`);
  fs.writeFileSync(pinFile(root), `${JSON.stringify({ version, baseUrl, sourceHash: engineSourceHash(root), assets }, null, 2)}\n`);
  console.log(`engine/prebuilt.json 에 ${Object.keys(assets).length}개를 고정했습니다`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const value = (name) => { const at = process.argv.indexOf(name); return at < 0 ? "" : process.argv[at + 1] ?? ""; };
  const [dir, version, baseUrl] = ["--pin", "--version", "--base-url"].map(value);
  if (!dir || !version || !baseUrl) { console.error(`사용법: --pin <폴더> --version <vX.Y.Z> --base-url <https 주소>${os.EOL}`); process.exit(2); }
  pinRelease({ root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."), dir, version, baseUrl });
}
