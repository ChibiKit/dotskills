import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { repoScanner } from "../scripts/lib/privacy-scan.mjs";

const run = (...args) => spawnSync(process.execPath, ["scripts/cli.mjs", "guide", ...args], { encoding: "utf8", env: { ...process.env, DOTSKILLS_LANG: "en" } });

test("project card and boundary references are reachable and public", () => {
  const result = run("check");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /LEAK_COUNT=0/);
  const dir = "skills/master-prompt/references/";
  const protocol = fs.readFileSync(dir + "protocol.md", "utf8");
  assert.ok(protocol.includes("](testing-boundaries.md)"));
  const { scan } = repoScanner(".");
  for (const file of ["docs/guide.md", dir + "testing-boundaries.md"]) {
    const text = fs.readFileSync(file, "utf8");
    assert.deepEqual(scan(file, text), []);
    if (file.startsWith(dir)) {
      for (const word of ["Clock", "Fs", "Store", "Http", "proptest", "Hypothesis", "fast-check", "shrinking", "--replay"]) {
        assert.ok(text.includes(word), word);
      }
    }
  }
});

test("guide init is exclusive and check enforces sections, byte limit and privacy", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guide-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "GUIDE.md");
  const check = () => run("check", "--root", root);
  assert.equal(check().status, 1);
  assert.equal(run("init", "--root", root).status, 0);
  const template = fs.readFileSync(file, "utf8").replace(/Describe (.+) here\./g, "Completed $1.");
  const full = template + "가" + "x".repeat(3072 - Buffer.byteLength(template + "가"));
  fs.writeFileSync(file, full);
  assert.equal(check().status, 0);
  assert.equal(run("init", "--root", root).status, 1);
  assert.equal(fs.readFileSync(file, "utf8"), full);
  for (const bad of [full + "x", template.replace("## Purpose", "# Purpose"), template.replace("Completed purpose.", "")]) {
    fs.writeFileSync(file, bad);
    assert.equal(check().status, 1);
  }
  fs.mkdirSync(path.join(root, ".dotskills"));
  fs.writeFileSync(path.join(root, ".dotskills/config.json"), JSON.stringify({ version: 1, privacy: { denyTerms: ["private-example"] } }));
  for (const leak of ["ABC-123", "someone" + "@" + "company.io", "private-example"]) {
    fs.writeFileSync(file, template + leak);
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /LEAK_COUNT=1/, result.stderr);
    assert.ok(!(result.stdout + result.stderr).includes(leak));
  }
});

test("guide rejects even one remaining init prompt", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guide-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(run("init", "--root", root).status, 0);
  const file = path.join(root, "GUIDE.md");
  const check = () => run("check", "--root", root);
  const result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /replace/i);
  const filled = fs.readFileSync(file, "utf8").replace(/Describe (.+) here\./g, "Completed $1.");
  fs.writeFileSync(file, filled + "Describe purpose here.");
  assert.equal(check().status, 1);
  fs.writeFileSync(file, filled);
  assert.equal(check().status, 0);
});

test("guide rejects labeled credentials and Git Bash home paths but accepts digests and timestamps", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guide-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const card = fs.readFileSync("GUIDE.md", "utf8"), sha512 = "3c9f0a7be45d2186".repeat(8), secret = sha512.slice(0, 64), user = "develo" + "per";
  const check = extra => {
    fs.writeFileSync(path.join(root, "GUIDE.md"), card + "\n" + extra + "\n");
    return run("check", "--root", root);
  };
  for (const extra of ["CLIENT_SECRET=" + secret, "client_secret: " + secret, "password: hunter2", "Password = hunter2", "**password**: hunter2", '"password": "hunter2"',
    "DB_PASSWD=hunter2", "API_KEY: " + secret, "api-key: " + secret, "ACCESS_TOKEN: " + secret, "secret: " + secret,
    ["/c/Users", user, "repo"].join("/"), ["/D/users", user].join("/"), ["/mnt/c/Users", user].join("/"), ["cd '/c/Users", user + "'"].join("/")]) {
    const result = check(extra);
    assert.equal(result.status, 1, extra);
    assert.match(result.stdout, /LEAK_COUNT=[1-9]/, extra);
  }
  for (const extra of [sha512, sha512.toUpperCase(), "SHA-512: " + sha512, "sha512=" + sha512, "Updated 2027-01-01T09:30:00Z", "2027-01-01T09:30:00.123+09:00", "20270101T093000Z",
    "Timestamps follow ISO-8601.", "Files use UTF-8 and SHA-256.", "Never print a password or a token.", "Read secrets from the environment.", "Clone into /c/Users/<name>/repo."]) {
    const result = check(extra);
    assert.equal(result.status, 0, extra + result.stderr);
  }
});

test("guide accepts labeled hashes and rejects credentials and home paths", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guide-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const digest = "f98a654b37c02de1".repeat(4);
  const card = fs.readFileSync("GUIDE.md", "utf8") + "\nGit " + digest.slice(0, 40) + "\nSHA-256: " + digest;
  for (const extra of ["", "KEY=" + digest, "sk-" + "a".repeat(40), "sk-" + digest, "ghp_" + digest, "AKIA" + digest.slice(0, 16).toUpperCase(),
    "-----BEGIN PRIVATE KEY-----", ["/home", "developer", "repo"].join("/")]) {
    fs.writeFileSync(path.join(root, "GUIDE.md"), card + "\n" + extra);
    assert.equal(run("check", "--root", root).status, extra ? 1 : 0);
  }
});
