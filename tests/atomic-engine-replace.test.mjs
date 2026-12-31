import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { installEngine } from "../scripts/lib/engine.mjs";

test("Windows live image replacement, fallback, cleanup and version rollback", {
  skip: process.platform !== "win32",
}, async t => {
  if (spawnSync("cargo", ["--version"]).error?.code === "ENOENT") return t.skip("cargo is not installed");
  const repo = path.resolve(import.meta.dirname, "..");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "engine-lock-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  t.mock.method(os, "homedir", () => root);
  const home = path.join(root, "home");
  const bin = path.join(home, "bin");
  const exe = path.join(bin, "dotskills.exe");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, "engine"));
  fs.writeFileSync(path.join(root, "engine", "Cargo.toml"), "");
  const version = JSON.parse(fs.readFileSync(path.join(repo, "package.json"))).version;
  const manifest = path.join(root, "package.json");
  fs.writeFileSync(manifest, JSON.stringify({ version }));
  const target = path.join(root, "target");
  execFileSync("cargo", ["build", "--locked"], {
    cwd: path.join(repo, "engine"), env: { ...process.env, CARGO_TARGET_DIR: target },
  });
  const built = path.join(target, "debug", "dotskills.exe");
  const cargo = path.join(root, "stage.cjs");
  fs.writeFileSync(cargo, `const fs = require("fs"), path = require("path");
    const release = path.join(process.env.CARGO_TARGET_DIR, "release");
    fs.mkdirSync(release, {recursive:true});
    fs.copyFileSync(process.env.ARTIFACT, path.join(release, "dotskills.exe"));`);
  const install = (artifact = built) => installEngine({ root, home, env: {
    ...process.env, CARGO_TARGET_DIR: path.join(root, "build"), DOTSKILLS_CARGO: cargo, ARTIFACT: artifact,
  } });
  function stageNode() {
    const tmp = exe + ".fixture";
    fs.copyFileSync(process.execPath, tmp);
    fs.renameSync(tmp, exe);
  }
  const copy = fs.copyFileSync;
  t.mock.method(fs, "copyFileSync", (src, dest, ...args) => {
    if (src === process.execPath && dest === exe && fs.existsSync(exe)) {
      throw Object.assign(new Error("copyfile UNKNOWN"), { errno: -4094 });
    }
    return copy(src, dest, ...args);
  });
  const children = [];
  async function stop() {
    await Promise.all(children.splice(0).map(async child => {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }));
  }
  try {
    for (let i = 0; i < 2; i++) {
      stageNode();
      const child = spawn(exe, ["-e", "console.log('ready');process.stdin.resume()"]);
      children.push(child);
      await once(child.stdout, "data");
      if (!i) {
        assert.equal(install(), true);
        assert.ok(fs.existsSync(exe + ".old"));
      }
    }
    assert.throws(() => fs.copyFileSync(built, exe), e => {
      console.log("direct copy", e.code);
      return ["EPERM", "EBUSY", "EACCES"].includes(e.code);
    });
    const start = performance.now();
    assert.equal(install(), true);
    console.log("install ms", performance.now() - start);
    assert.equal(execFileSync(exe, ["--version"], { encoding: "utf8" }).trim(), "dotskills " + version);
    assert.ok(fs.readdirSync(bin).some(name => /^dotskills\.exe\.old\.\d+\.\d+$/.test(name)));
  } finally { await stop(); }
  const failed = exe + ".failed." + process.pid;
  fs.writeFileSync(failed, "stale");
  fs.writeFileSync(failed + ".keep", "unrelated");
  assert.equal(install(), true);
  assert.equal(fs.existsSync(failed), false);
  assert.equal(fs.readFileSync(failed + ".keep", "utf8"), "unrelated");
  assert.deepEqual(fs.readdirSync(bin).filter(name => name.includes(".old")), []);
  stageNode();
  const rename = fs.renameSync;
  let published = 0;
  let injectFailure = false;
  let movedFailed = false;
  t.mock.method(fs, "renameSync", (src, dest) => {
    if (dest === exe) published++;
    if (injectFailure && dest.endsWith("repo-path")) throw new Error("publication failed");
    if (src === exe && dest.includes(".failed.")) movedFailed = true;
    if (injectFailure && dest === exe && src.includes(".old-") && fs.existsSync(exe)) {
      throw Object.assign(new Error("live image"), { code: "EPERM" });
    }
    return rename(src, dest);
  });
  const invalid = install(cargo);
  fs.writeFileSync(manifest, JSON.stringify({ version: version + "-drift" }));
  assert.equal(install(), false);
  assert.deepEqual({ invalid, published }, { invalid: false, published: 0 });
  fs.writeFileSync(manifest, JSON.stringify({ version }));
  injectFailure = true;
  assert.equal(install(), false);
  assert.ok(movedFailed);
  assert.equal(execFileSync(exe, ["--version"], { encoding: "utf8" }).trim(), process.version);
});
