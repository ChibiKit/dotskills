// node --test tests/privacy-gate.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createScanner, loadTerms } from "../scripts/lib/privacy-scan.mjs";
import { publicFiles, readPublicPaths } from "../scripts/lib/public-manifest.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "privacy-gate-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const w = (root, rel, text) => { const f = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const rules = (text, options, file = "a.md") => createScanner(options)(file, text).map((hit) => hit.rule);
// 이 파일도 공개 검사를 받으므로 걸리는 값은 조각으로 만든다.
const join = (...parts) => parts.join("");

let n = 0;
/** 엔진의 시험(`engine/src/hub/fast_tests.rs`)도 같은 줄을 본다. */
const CODE_LINES = ["token: Vec<u8>,", "const token = sha256(input)", "password: config2.password,", "pub token: Option<Vec<u8>>,", "token: Uint8Array,", "token: NonZeroU64,",
  "let secret = base64::decode(raw2)?", "token = hmac_sha256(", "password=config2.auth.password)", "secret: crypto.createHash2(input).digest(),"];
const BARE_SECRETS = ["hunter2".repeat(2), ["hunter2", "hunter2"].join("."), ["abc123", "def456"].join(".") + ",", "hunter2".repeat(2) + "(x)", ["pa55", "word<9>"].join("")];
/** 게이트와 그 의존 파일만 둔 작은 저장소. */
function repo(files, manifest) {
  const root = path.join(tmp, `r${n++}`);
  for (const file of ["scripts/privacy-gate.mjs", "scripts/dotskills-config.mjs", "scripts/lib/privacy-scan.mjs", "scripts/lib/privacy-patterns.json", "scripts/lib/public-manifest.mjs"]) w(root, file, fs.readFileSync(path.join(REPO, file)));
  for (const [rel, text] of Object.entries(files)) w(root, rel, text);
  w(root, "public-manifest", manifest.join("\n"));
  return root;
}
const gate = (root, args = [], env = {}) => spawnSync(process.execPath, [path.join(root, "scripts/privacy-gate.mjs"), ...args], { cwd: root, encoding: "utf8", env: { ...process.env, PRIVACY_DENY_TERMS: "", DOTSKILLS_HOME: path.join(root, "home"), ...env } });

test("형식 규칙: 홈 경로·드라이브 경로·이메일·키를 찾고 자리표시와 예시는 넘긴다", () => {
  assert.deepEqual(rules(join("C:", "\\Users\\", "realperson\\x")), ["user-home"]);
  assert.deepEqual(rules(join("/ho", "me/realperson/x")), ["user-home"]);
  assert.deepEqual(rules(join("D:", "/games/x")), ["drive-path"]);
  assert.deepEqual(rules(join("someone", "@", "company.io")), ["email"]);
  assert.deepEqual(rules(join("gh", "p_", "Zk39fQmX71LrTbVw82NcYpHs64JdGaEu05Rx")), ["secret"]);
  for (const ok of ["C:\\Users\\<name>\\x", "/home/user/x", "$HOME/x", "a@example.com", "x@users.noreply.github.com", "https://example.com/a", "C:\\Windows\\System32"]) assert.deepEqual(rules(ok), [], ok);
  assert.deepEqual(rules(join("D:", "/work/x"), {}, "tests/a.test.mjs"), [], "시험의 합성 드라이브 경로");
  assert.deepEqual(rules(join("someone", "@", "company.io"), { allowEmails: [join("someone", "@", "company.io")] }), []);
});

test("이름 규칙: 대소문자를 가리지 않고 파일 이름과 바이너리에도 적용한다", () => {
  const scan = createScanner({ terms: ["hidden-app", "/hid-\\d+/"] });
  assert.deepEqual(scan("a.md", "x\nHidden-App\n"), [{ file: "a.md", line: 2, rule: "private-name" }]);
  assert.equal(scan("docs/hidden-app.md", "").length, 1);
  assert.equal(scan("a.bin", Buffer.from("\0\0hidden-app\0")).length, 1);
  assert.equal(scan("a.md", "HID-42").length, 1);
});

test("공식 연락처: 정확히 그 이메일만 통과하고, 같은 이름이 든 다른 이메일·경로·글은 계속 잡는다", () => {
  const contact = "norong.lee@chibikit.com", name = join("nor", "ong"), Name = join("Nor", "ong");
  const options = { terms: [name, `/${name}\\.lee/`] };
  for (const ok of [contact, `ChibiKit <${contact}>`, `"email": "${contact}"`, `${contact}, ${contact}.`]) assert.deepEqual(rules(ok, options), [], ok);
  assert.deepEqual(createScanner(options)("a.bin", Buffer.from(`\0${contact}\0`)), []);

  const home = join("C:", "\\Users\\");
  const blocked = {
    [home + Name]: ["user-home", "private-name"],
    [join("/ho", "me/") + name]: ["user-home", "private-name"],
    [home + contact]: ["user-home", "private-name"],
    [join("/srv/", contact)]: ["private-name"],
    [join(contact, "/x")]: ["private-name"],
    [join(name, "@", "gmail.com")]: ["email", "private-name"],
    [join(name, "@", "chibikit.com")]: ["email", "private-name"],
    [join(Name, ".Lee", "@", "chibikit.com")]: ["email", "private-name"],
    [join("x", contact)]: ["email", "private-name"],
    [join("x.", contact)]: ["email", "private-name"],
    [join(contact, ".evil.io")]: ["email", "private-name"],
    [join(contact, "-x")]: ["private-name"],
    [join(name, ".lee")]: ["private-name"],
    [`${contact} ${Name}`]: ["private-name"],
    [`${Name} ${contact}`]: ["private-name"],
    [`${contact} ${join("someone", "@", "company.io")}`]: ["email"],
  };
  for (const [text, expected] of Object.entries(blocked)) assert.deepEqual([...new Set(rules(text, options))], expected, text);
});

test("이름 목록은 비공개 오버레이·환경변수·설정을 합친다", () => {
  const root = path.join(tmp, "terms");
  assert.deepEqual(loadTerms({ root, env: {} }), []);
  w(root, "overlay/privacy-terms.json", JSON.stringify({ terms: ["one"] }));
  assert.deepEqual(loadTerms({ root, env: { PRIVACY_DENY_TERMS: "two\none\n" }, configured: ["three"] }), ["one", "two", "three"]);
});

test("허용 목록: 비공개 플러그인을 거르고, 목록 밖·중복·탈출·없는 파일을 다룬다", () => {
  const root = repo({
    "plugins/open/dotskills.plugin.json": "{}", "plugins/closed/dotskills.plugin.json": "{}", "unlisted.md": "x",
    ".claude-plugin/marketplace.json": JSON.stringify({ name: "m", plugins: [{ name: "open" }, { name: "closed" }] }),
    "skill-placement.json": JSON.stringify({ open: {}, closed: {} }),
  }, ["# 설명", "plugins/open/dotskills.plugin.json", ".claude-plugin/marketplace.json", "skill-placement.json"]);
  const out = Object.fromEntries(publicFiles(root).map(({ file, data }) => [file, data.toString()]));
  assert.equal(Object.keys(out).length, 3);
  assert.deepEqual(JSON.parse(out[".claude-plugin/marketplace.json"]).plugins, [{ name: "open" }]);
  assert.deepEqual(JSON.parse(out["skill-placement.json"]), { open: {} });
  for (const bad of ["../x", "/x", "a\\b", "plugins/*", "x\nx"]) { w(root, "public-manifest", bad); assert.throws(() => readPublicPaths(root), undefined, bad); }
  w(root, "public-manifest", "missing.md");
  assert.throws(() => publicFiles(root));
});

test("게이트: 적중하면 값을 숨긴 채 실패하고, 통과하면 목록의 파일만 빈 폴더로 내보낸다", () => {
  const root = repo({ "ok.md": "fine\n", "bad.md": "hidden-app\n" }, ["ok.md", "bad.md"]);
  const env = { PRIVACY_DENY_TERMS: "hidden-app" }, out = path.join(root, "out");
  const failed = gate(root, ["--export", out], env);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /bad\.md:1 {2}private-name/);
  assert.doesNotMatch(failed.stdout + failed.stderr, /hidden-app/);
  assert.equal(fs.existsSync(out), false);
  w(root, "public-manifest", "ok.md\n");
  assert.equal(gate(root, ["--require-terms"]).status, 1, "이름 목록이 없으면 공개 직전 검사는 실패");
  assert.equal(gate(root, ["--require-terms", "--export", out], env).status, 0);
  assert.deepEqual(fs.readdirSync(out), ["ok.md"]);
  assert.equal(gate(root, ["--export", out], env).status, 1, "비어 있지 않은 폴더");
  assert.equal(gate(root, ["--nope"], env).status, 2);
});

test("공개판: package.json 에서 공개 목록이 있어야 도는 privacy-gate 만 빼고 나머지는 그대로 둔다", () => {
  const pkg = { name: "x", version: "1.0.0", scripts: { test: "node t.mjs", "privacy-gate": "node scripts/privacy-gate.mjs" }, license: "MIT" };
  const root = repo({ "package.json": JSON.stringify(pkg), "sub/package.json": JSON.stringify(pkg) }, ["package.json", "sub/package.json"]);
  const out = path.join(root, "out"), read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
  assert.equal(gate(root, ["--export", out]).status, 0);
  assert.deepEqual(read(out, "package.json"), { ...pkg, scripts: { test: "node t.mjs" } });
  assert.deepEqual(read(out, "sub/package.json"), pkg, "루트의 package.json 만 고친다");
  assert.deepEqual(read(root, "package.json"), pkg, "원본은 바꾸지 않는다");
  w(root, "package.json", JSON.stringify({ name: "x" }));
  assert.deepEqual(JSON.parse(publicFiles(root)[0].data), { name: "x" }, "scripts 가 없는 package.json");
});

test("공개판: 이 저장소의 package.json 과 README 는 공개판에서 돌지 않는 privacy-gate 를 안내하지 않는다", () => {
  // 공개판에는 public-manifest 가 없으므로 그 트리의 파일이 곧 공개 내용이다.
  const text = fs.existsSync(path.join(REPO, "public-manifest"))
    ? Object.fromEntries(publicFiles(REPO).map(({ file, data }) => [file, data.toString()]))
    : Object.fromEntries(["package.json", "README.md"].map((file) => [file, fs.readFileSync(path.join(REPO, file), "utf8")]));
  assert.deepEqual(JSON.parse(text["package.json"]).scripts, { test: "node scripts/test-all.mjs" });
  assert.doesNotMatch(text["README.md"], /privacy-gate|public-manifest/);
});
test("escaped Windows home after a literal newline escape", () => {
  assert.deepEqual(rules(join("\\n", "C:", "\\\\Users\\\\", "realperson")), ["user-home"]);
  assert.deepEqual(rules("https://example.com/home/page"), []);
});

test("credential suffixes and bare assignments", () => {
  const value = "hunter2".repeat(2);
  for (const prefix of ["DB_PASSWORD=", "PASSWORD=", "password: "]) assert.deepEqual(rules(prefix + value), ["secret"]);
  for (const key of ["client_secret", "access_token"]) assert.deepEqual(rules(JSON.stringify({ [key]: value })), ["secret"]);
  assert.deepEqual(rules(join("redis://:", value, "@host")), ["secret"]);
  assert.deepEqual(rules(join('DB_PASSWORD="', value, '"')), ["secret"]);
  for (const safe of ['DB_PASSWORD="$DB_PASSWORD_FROM_ENV"', "password: alphabet", "PASSWORD=abc1234", "let token = &found[0];"]) {
    assert.deepEqual(rules(safe), []);
  }
});

test("quoted credentials and URL credentials are private, identifiers are not", () => {
  assert.deepEqual(rules(join('{"password": "',"hunter2".repeat(2),'"}')),["secret"]);
  assert.deepEqual(rules(join("postgres://","u:pa55word99","@h/db")),["secret"]);
  for (const line of ["let token = generate_token();", "token: CancellationToken,"]) assert.deepEqual(rules(line),[]);
});

test("a dollar sign inside a quoted secret does not hide it, a whole environment reference is allowed", () => {
  for (const value of ["pa$sw0rd99", "$tr0ng-Passw0rd", "hunter2hunter2$", "$MY_PASS-hunter2", "${MY_PASS}hunter2"]) {
    for (const quote of ['"', "'"]) assert.deepEqual(rules(join("password=", quote, value, quote)), ["secret"], value);
  }
  for (const value of ["$MY_PASS", "$MY_LONG_PASSWORD", "${MY_PASS}", "${MY_LONG_PASSWORD}", "$env:MY_PASSWORD", ""]) {
    for (const quote of ['"', "'"]) assert.deepEqual(rules(join("password=", quote, value, quote)), [], value);
  }
});

test("types, calls and property references are not bare secrets, literal values still are", () => {
  for (const line of CODE_LINES) assert.deepEqual(rules(line), [], line);
  for (const value of BARE_SECRETS) for (const key of ["password=", "token: "]) assert.deepEqual(rules(key + value), ["secret"], value);
});
