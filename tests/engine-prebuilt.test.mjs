// 릴리스 실행 파일은 저장소에 고정한 SHA-256 과 엔진 소스 해시가 모두 맞을 때만 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { engineAssetName, engineSourceHash, fetchPrebuiltEngine } from "../scripts/lib/engine-prebuilt.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

test("embedded privacy rules affect the prebuilt source hash", () => sandbox(({ root }) => {
  const file = path.join(root, "scripts", "lib", "privacy-patterns.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}");
  const before = engineSourceHash(root);
  fs.writeFileSync(file, JSON.stringify({ credential: "changed" }));
  assert.notEqual(engineSourceHash(root), before);
}));

function sandbox(run) {
  const base = createTempDir("dotskills-test-prebuilt-"), root = path.join(base, "root"), release = path.join(base, "release"), stage = path.join(base, "stage");
  for (const dir of [path.join(root, "engine", "src"), release, stage]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, "engine", "Cargo.toml"), "[package]\n");
  fs.writeFileSync(path.join(root, "engine", "src", "main.rs"), "fn main() {}\n");
  fs.writeFileSync(path.join(release, engineAssetName()), "binary");
  const pin = (change = {}) => fs.writeFileSync(path.join(root, "engine", "prebuilt.json"), JSON.stringify({
    version: "v1.0.0", baseUrl: "https://example.invalid/release", sourceHash: engineSourceHash(root),
    assets: { [engineAssetName()]: createHash("sha256").update("binary").digest("hex") }, ...change,
  }));
  try { run({ root, pin, stage, fetch: () => fetchPrebuiltEngine({ root, stage, env: { DOTSKILLS_ENGINE_PREBUILT: release } }) }); } finally { removeTempDir(base); }
}

test("해시가 모두 맞으면 쓴다", () => sandbox(({ pin, fetch }) => {
  pin();
  const got = fetch();
  assert.equal(got.version, "v1.0.0");
  assert.equal(fs.readFileSync(got.file, "utf8"), "binary");
}));

test("SHA-256 이 다르거나 엔진 소스를 고쳤으면 쓰지 않는다", () => sandbox(({ root, pin, fetch }) => {
  pin({ assets: { [engineAssetName()]: "0".repeat(64) } });
  assert.match(fetch().reason, /SHA-256/);
  pin();
  fs.appendFileSync(path.join(root, "engine", "src", "main.rs"), "// changed\n");
  assert.match(fetch().reason, /소스/);
}));

test("소스 해시는 줄바꿈 변환에 흔들리지 않는다", () => sandbox(({ root }) => {
  const before = engineSourceHash(root), file = path.join(root, "engine", "src", "main.rs");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll("\n", "\r\n"));
  assert.equal(engineSourceHash(root), before);
}));

test("고정한 실행 파일이 없으면 이유를 돌려주고 멈추지 않는다", () => sandbox(({ pin, fetch }) => {
  pin({ assets: {} });
  assert.ok(fetch().reason);
}));
