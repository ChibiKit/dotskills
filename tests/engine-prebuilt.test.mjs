// 릴리스 실행 파일은 저장소에 고정한 SHA-256 과 엔진 소스 해시가 모두 맞을 때만 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { downloadEngine, engineAssetName, engineSourceHash, fetchPrebuiltEngine } from "../scripts/lib/engine-prebuilt.mjs";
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
  const fetch = ({ base: from = release, ...options } = {}) => fetchPrebuiltEngine({ root, stage, env: from ? { DOTSKILLS_ENGINE_PREBUILT: from } : {}, ...options });
  try { run({ root, pin, stage, release, fetch }); } finally { removeTempDir(base); }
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

test("고정한 주소는 https 만 받고, 폴더는 환경변수로만 고른다", () => sandbox(({ pin, release, fetch }) => {
  const urls = [], download = (url, file) => { urls.push(url); fs.writeFileSync(file, "binary"); };
  // 폴더에는 해시까지 맞는 실행 파일이 있다.
  for (const baseUrl of [release, path.relative(process.cwd(), release), `file://${release}`, "http://example.invalid/r", "//example.invalid/r", "example.invalid/r", "https:", "https://", "https://u:p@example.invalid/r", "https://example.invalid/r?x=1", "https://example.invalid/r#x", "", 7]) {
    pin({ baseUrl });
    const got = fetch({ base: null, download });
    assert.deepEqual([got.file, got.rejected], [undefined, true], String(baseUrl));
    assert.match(got.reason, /https/, String(baseUrl));
  }
  assert.deepEqual(urls, []);
  for (const baseUrl of ["https://example.invalid/r", "https://example.invalid/r/", "HTTPS://example.invalid/r"]) {
    pin({ baseUrl });
    assert.ok(fetch({ base: null, download }).file, baseUrl);
    assert.equal(urls.pop(), `https://example.invalid/r/${engineAssetName()}`);
  }
  for (const base of ["http://example.invalid/r", "ftp://example.invalid/r", `file://${release}`]) assert.match(fetch({ base, download }).reason, /https/, base);
  assert.deepEqual(urls, []);
}));

const openssl = spawnSync("openssl", ["version"], { windowsHide: true }).status === 0;
test("내려받기: 처음 주소도, https 가 넘겨준 주소도 https 가 아니면 받지 않는다", { skip: !openssl && "시험용 인증서를 만들 openssl 이 없다" }, async (t) => {
  const base = createTempDir("dotskills-test-https-"), [key, cert, file] = ["key.pem", "cert.pem", "out"].map((name) => path.join(base, name));
  // Git Bash 의 openssl 이 /CN 을 경로로 바꾸지 않게 한다.
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=127.0.0.1"], { stdio: "pipe", windowsHide: true, env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  // execFileSync 가 이 프로세스를 세우므로 서버는 따로 띄운다.
  const server = spawn(process.execPath, ["-e", `const fs = require("fs"), http = require("http"), https = require("https");
    const plain = http.createServer((_, res) => res.end("PLAIN")).listen(0, "127.0.0.1", () => {
      const at = "http://127.0.0.1:" + plain.address().port;
      const safe = https.createServer({ key: fs.readFileSync(process.argv[1]), cert: fs.readFileSync(process.argv[2]) }, (req, res) => req.url === "/file" ? res.end("SAFE") : res.writeHead(302, { location: req.url === "/down" ? at : "/file" }).end());
      safe.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ at, tls: "https://127.0.0.1:" + safe.address().port })));
    });`, key, cert], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  t.after(async () => { const exited = once(server, "exit"); server.kill(); await exited; removeTempDir(base); });
  const { at, tls } = JSON.parse(String((await once(server.stdout, "data"))[0]));
  // 시험용 인증서만 믿게 하고, 나머지 인자는 실제로 쓰는 그대로 둔다.
  const get = (url) => { fs.rmSync(file, { force: true }); downloadEngine(url, file, (curl, args, options) => execFileSync(curl, ["--insecure", ...args], options)); return fs.readFileSync(file, "utf8"); };
  assert.equal(get(`${tls}/up`), "SAFE", "https 안에서 넘겨주는 것은 따라간다");
  for (const url of [at, `${tls}/down`]) {
    assert.throws(() => get(url), /rotocol/, url);
    assert.ok(!fs.existsSync(file), url);
  }
});
