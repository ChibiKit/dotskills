// 시험용 가짜 cargo(DOTSKILLS_CARGO 로 지정). 인자·CARGO_TARGET_DIR 을 FAKE_CARGO_LOG 에 적고 가짜 산출물을 만든다.
// FAKE_CARGO_MODE: ok(기본) | fail(종료 101) | nobin(산출물 없이 종료 0), FAKE_CARGO_TAG: 산출물 내용 꼬리표.
const fs = require("fs"), path = require("path");
const image = "FAKE-ENGINE-" + (process.env.FAKE_CARGO_TAG || "x");
if (process.argv[2] === "--verify") {
  if (fs.readFileSync(process.argv[3], "utf8") !== image) process.exit(1);
  console.log("dotskills " + require("../package.json").version);
  process.exit(0);
}
const log = process.env.FAKE_CARGO_LOG;
if (log) fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), target: process.env.CARGO_TARGET_DIR || null, cwd: process.cwd() }) + "\n");
const mode = process.env.FAKE_CARGO_MODE || "ok";
if (process.env.FAKE_CARGO_TARGET_ENV_LOG) fs.appendFileSync(process.env.FAKE_CARGO_TARGET_ENV_LOG, JSON.stringify({ buildTarget: process.env.CARGO_BUILD_TARGET ?? null }) + "\n");
if (mode === "noisy") process.stderr.write("x".repeat(3 * 1024 * 1024));
if (mode === "fail") { process.stderr.write("line1\nline2\nerror: could not compile dotskills\n"); process.exit(101); }
if (mode === "nobin") process.exit(0);
// FAKE_CARGO_TRIPLE: 쉼표로 나눈 폴더 이름들(예 "x86_64-test" 또는 "a,b" 둘 다는 아님). 지정하면 <target>/<triple>/release/ 에만 쓴다(.cargo/config.toml 의 build.target 흉내).
const exe = process.platform === "win32" ? "dotskills.exe" : "dotskills";
const dir = process.env.FAKE_CARGO_TRIPLE
  ? path.join(process.env.CARGO_TARGET_DIR, ...process.env.FAKE_CARGO_TRIPLE.split(","), "release")
  : path.join(process.env.CARGO_TARGET_DIR, "release");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, exe), image);
process.exit(0);