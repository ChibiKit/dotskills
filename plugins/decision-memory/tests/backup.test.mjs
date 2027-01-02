// node --test plugins/decision-memory/tests/backup.test.mjs
// dm3 계약: lib/backup.mjs + scripts/dm-backup.mjs — 결정 기억 DB 의 NAS 백업 사본(VACUUM INTO), 해시 검증, 보존 개수, 복원.
// 이 과제는 dm1 저장소 코드에 의존하지 않는다: 시험이 node:sqlite 로 원본 DB 를 직접 만든다.
// "NAS" 는 시험에서 임시 폴더(destDir)로 대신한다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { backupName } from "../lib/backup.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = pathToFileURL(path.resolve(here, "..", "lib", "backup.mjs")).href;
const CLI = path.resolve(here, "..", "scripts", "dm-backup.mjs");
const parent = process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(parent, { recursive: true });
const BASE = fs.mkdtempSync(path.join(parent, "suite-"));
after(() => fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 5 }));
const load = () => import(LIB);

function mk() {
  return fs.mkdtempSync(path.join(BASE, "dm3-"));
}
// 사용자의 state/local.json(backupDenyRoots·backupDir)이 결과를 바꾸지 않게 빈 데이터 폴더를 쓴다. CLI 자식도 물려받는다.
process.env.DOTSKILLS_HOME = mk();
function makeDb(dir, rows = 3) {
  const p = path.join(dir, "src.db");
  const d = new DatabaseSync(p);
  d.exec("pragma journal_mode = wal");
  d.exec("create table decisions (id integer primary key, text text)");
  d.exec("create virtual table memory_fts using fts5(text, tokenize='trigram')");
  for (let i = 1; i <= rows; i++) {
    d.prepare("insert into decisions (text) values (?)").run(`결정 ${i}번: Docker 는 건드리지 않음`);
    d.prepare("insert into memory_fts (text) values (?)").run(`결정 ${i}번: Docker 는 건드리지 않음`);
  }
  d.close();
  return p;
}
/** 어느 OS 에서도 만들 수 없는 폴더: 이미 있는 파일의 아래. 드라이브 문자 경로는 POSIX 에서 보통 폴더 이름이라 그대로 만들어진다. */
const unreachable = (file) => path.join(file, "no-such-nas");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const day = (iso) => new Date(iso + "T03:00:00+09:00");
function cli(args, env = {}) {
  const e = { ...process.env, ...env };
  delete e.DM_NAS_DIR;
  Object.assign(e, env);
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: e });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}

test("백업: 날짜 이름 사본 + sha256 사이드카가 생기고, 사본은 열리고 원본과 같은 행을 가진다", async () => {
  const { backupDb } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  const r = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  assert.equal(r.ok, true, r.error);
  assert.equal(path.basename(r.file), backupName(src) + "-20261107.db");
  assert.ok(fs.existsSync(r.file) && fs.existsSync(r.file + ".sha256"));
  assert.equal(r.sha256, sha(r.file));
  assert.match(fs.readFileSync(r.file + ".sha256", "utf8"), new RegExp(`^${r.sha256}\\s+${backupName(src)}-20261107\\.db\\s*$`));
  const d = new DatabaseSync(r.file, { readOnly: true });
  assert.equal(d.prepare("select count(*) c from decisions").get().c, 3);
  assert.equal(d.prepare("select count(*) c from memory_fts where memory_fts match ?").get('"Docker"').c, 3, "FTS 도 복사됨");
  d.close();
});

test("원본은 변하지 않고 백업 중·뒤에도 쓸 수 있다(WAL 열린 상태 포함)", async () => {
  const { backupDb } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const live = new DatabaseSync(src);
  live.exec("pragma journal_mode = wal");
  const before = live.prepare("select count(*) c from decisions").get().c;
  const r = backupDb({ dbPath: src, destDir: path.join(mk(), "nas"), now: day("2026-11-07") });
  assert.equal(r.ok, true, r.error);
  live.prepare("insert into decisions (text) values (?)").run("백업 뒤 추가");
  assert.equal(live.prepare("select count(*) c from decisions").get().c, before + 1);
  live.close();
});

test("같은 날 다시 실행하면 skipped(이미 검증된 오늘 사본), force 면 다시 만든다", async () => {
  const { backupDb } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  const a = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  const b = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  assert.equal(b.ok, true);
  assert.equal(b.skipped, true);
  assert.equal(b.file, a.file);
  const c = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07"), force: true });
  assert.equal(c.ok, true);
  assert.notEqual(c.skipped, true);
});

test("오늘 사본이 깨져 있으면 skip 하지 않고 다시 만든다", async () => {
  const { backupDb, verifyBackup } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  const a = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  fs.appendFileSync(a.file, "garbage");
  const b = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  assert.equal(b.ok, true);
  assert.notEqual(b.skipped, true);
  assert.equal(verifyBackup(b.file).ok, true);
});

test("보존: keep=7 이면 날짜 최신 7개만 남고 오래된 사본·사이드카는 지워진다, 다른 파일은 건드리지 않는다", async () => {
  const { backupDb, listBackups } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "notes.txt"), "남겨둘 파일");
  fs.writeFileSync(path.join(dest, "other-20200101.db"), "다른 DB 사본");
  let last;
  for (let d = 1; d <= 10; d++) last = backupDb({ dbPath: src, destDir: dest, keep: 7, now: day(`2026-11-${String(d).padStart(2, "0")}`) });
  assert.equal(last.ok, true, last.error);
  const list = listBackups(dest, backupName(src));
  assert.deepEqual(list.map((b) => b.date), ["20261110", "20261109", "20261108", "20261107", "20261106", "20261105", "20261104"]);
  assert.ok(!fs.existsSync(path.join(dest, backupName(src) + "-20261103.db")) && !fs.existsSync(path.join(dest, backupName(src) + "-20261103.db.sha256")));
  assert.ok(fs.existsSync(path.join(dest, "notes.txt")));
  assert.ok(fs.existsSync(path.join(dest, "other-20200101.db")), "다른 이름 접두 사본은 보존 대상이 아니다");
  assert.deepEqual(last.pruned.map((p) => path.basename(p)).sort(), [backupName(src) + "-20261103.db"]);
});

test("검증: verifyBackup — 정상 ok, 한 바이트 바뀌면 hash-mismatch, 사이드카 없으면 no-sidecar, integrity_check 실패 구분", async () => {
  const { backupDb, verifyBackup } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  const r = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  assert.deepEqual(verifyBackup(r.file), { ok: true, reason: null });
  const buf = fs.readFileSync(r.file);
  buf[buf.length - 5] ^= 0xff;
  fs.writeFileSync(r.file, buf);
  const bad = verifyBackup(r.file);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "hash-mismatch");
  fs.rmSync(r.file + ".sha256");
  assert.equal(verifyBackup(r.file).reason, "no-sidecar");
  // 해시는 맞지만 SQLite 가 아닌 파일
  const junk = path.join(dest, backupName(src) + "-20261101.db");
  fs.writeFileSync(junk, "이건 SQLite 가 아님".repeat(50));
  fs.writeFileSync(junk + ".sha256", `${sha(junk)}  ${backupName(src)}-20261101.db\n`);
  assert.equal(verifyBackup(junk).ok, false);
  assert.equal(verifyBackup(junk).reason, "integrity");
});

test("실패는 던지지 않는다: 닿을 수 없는 대상·원본 없음·막아 둔 대상은 {ok:false,error}, 본 DB 는 그대로 쓸 수 있다", async () => {
  const { backupDb } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const beforeHash = sha(src);
  const noNas = backupDb({ dbPath: src, destDir: unreachable(src), now: day("2026-11-07") });
  assert.equal(noNas.ok, false);
  assert.ok(typeof noNas.error === "string" && noNas.error.length > 0);
  const noSrc = backupDb({ dbPath: path.join(dir, "missing.db"), destDir: path.join(mk(), "nas"), now: day("2026-11-07") });
  assert.equal(noSrc.ok, false);
  const denied = path.join(mk(), "denied");
  const blocked = backupDb({ dbPath: src, destDir: path.join(denied, "x"), denyRoots: [denied], now: day("2026-11-07") });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /보관 금지|not allowed/);
  assert.equal(fs.existsSync(denied), false);
  assert.equal(sha(src), beforeHash, "실패 뒤 원본 불변");
  const d = new DatabaseSync(src);
  d.prepare("insert into decisions (text) values (?)").run("백업이 실패해도 본 기록은 계속 된다");
  d.close();
  // 대조군: 같은 입력이 정상 대상에서는 성공
  assert.equal(backupDb({ dbPath: src, destDir: path.join(mk(), "nas"), now: day("2026-11-07") }).ok, true);
});

test("복원: restoreBackup 은 검증 후 복사, 대상이 있으면 거부, force 면 기존 파일을 .bak-<시각> 으로 옮기고 복원, C: 대상은 거부", async () => {
  const { backupDb, restoreBackup } = await load();
  const dir = mk();
  const src = makeDb(dir, 3);
  const dest = path.join(mk(), "nas");
  const b = backupDb({ dbPath: src, destDir: dest, now: day("2026-11-07") });
  const target = path.join(mk(), "restored.db");
  const ok = restoreBackup({ file: b.file, dbPath: target });
  assert.equal(ok.ok, true, ok.error);
  const d = new DatabaseSync(target, { readOnly: true });
  assert.equal(d.prepare("select count(*) c from decisions").get().c, 3);
  d.close();
  const again = restoreBackup({ file: b.file, dbPath: target });
  assert.equal(again.ok, false);
  assert.match(again.error, /exists|이미/);
  const forced = restoreBackup({ file: b.file, dbPath: target, force: true });
  assert.equal(forced.ok, true, forced.error);
  const baks = fs.readdirSync(path.dirname(target)).filter((n) => /^restored\.db\.bak-/.test(n));
  assert.equal(baks.length, 1);
  // 복원 목적지는 주 DB 규칙: C: 는 허용(여기서는 없는 폴더라 복사 단계에서 실패할 뿐 C: 정책 거부가 아니다 — C: 에 아무것도 만들지 않는다), UNC·상대 경로는 거부.
  const onC = restoreBackup({ file: b.file, dbPath: "C:\\dm-restore-should-not-exist\\x.db" });
  assert.equal(onC.ok, false);
  assert.doesNotMatch(onC.error, /보관 금지|not allowed/, onC.error);
  assert.equal(fs.existsSync("C:\\dm-restore-should-not-exist"), false);
  assert.match(restoreBackup({ file: b.file, dbPath: "\\\\host\\share\\x.db" }).error, /UNC/);
  assert.match(restoreBackup({ file: b.file, dbPath: "relative\\x.db" }).error, /절대 경로|Absolute/);
});

test("깨진 사본은 복원을 거부하고 대상 파일을 건드리지 않는다", async () => {
  const { backupDb, restoreBackup } = await load();
  const dir = mk();
  const src = makeDb(dir);
  const b = backupDb({ dbPath: src, destDir: path.join(mk(), "nas"), now: day("2026-11-07") });
  const target = path.join(mk(), "keep.db");
  fs.writeFileSync(target, "기존 내용");
  const buf = fs.readFileSync(b.file);
  buf[100] ^= 0xff;
  fs.writeFileSync(b.file, buf);
  const r = restoreBackup({ file: b.file, dbPath: target, force: true });
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(target, "utf8"), "기존 내용");
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["keep.db"], "깨진 사본 때문에 .bak 를 만들지 않는다");
});

test("CLI run: 정상이면 JSON {ok:true,file} exit 0, 대상 폴더는 --dest 또는 DM_NAS_DIR", () => {
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  const a = cli(["run", "--db", src, "--dest", dest, "--date", "2026-11-07"]);
  assert.equal(a.code, 0, a.err);
  assert.equal(a.json.ok, true);
  assert.ok(fs.existsSync(path.join(dest, backupName(src) + "-20261107.db")));
  assert.equal(a.err, "", "실험 경고 등 stderr 출력 없음");
  const dest2 = path.join(mk(), "nas2");
  const b = cli(["run", "--db", src, "--date", "2026-11-08"], { DM_NAS_DIR: dest2 });
  assert.equal(b.code, 0, b.err);
  assert.ok(fs.existsSync(path.join(dest2, backupName(src) + "-20261108.db")));
});

test("CLI run 실패: exit 1 이지만 --soft 면 exit 0(훅·예약 작업이 본 작업을 막지 않게), JSON 에 ok:false", () => {
  const dir = mk();
  const src = makeDb(dir);
  const hard = cli(["run", "--db", src, "--dest", unreachable(src), "--date", "2026-11-07"]);
  assert.equal(hard.code, 1);
  assert.equal(hard.json.ok, false);
  const soft = cli(["run", "--db", src, "--dest", unreachable(src), "--date", "2026-11-07", "--soft"]);
  assert.equal(soft.code, 0);
  assert.equal(soft.json.ok, false);
});

test("백업 위치: --dest > DM_NAS_DIR > 이 PC 설정 > DOTSKILLS_HOME/backups/dm", async () => {
  const { resolveDest } = await load();
  const home = mk(), env = { DOTSKILLS_HOME: home };
  assert.equal(resolveDest({ env }), path.join(home, "backups", "dm"));
  fs.mkdirSync(path.join(home, "state"));
  fs.writeFileSync(path.join(home, "state", "local.json"), JSON.stringify({ backupDir: "/local" }));
  assert.equal(resolveDest({ env }), "/local");
  assert.equal(resolveDest({ env: { ...env, DM_NAS_DIR: "/env" } }), "/env");
  assert.equal(resolveDest({ env: { ...env, DM_NAS_DIR: "/env" }, dest: "/cli" }), "/cli");
});

test("CLI list·verify·restore", () => {
  const dir = mk();
  const src = makeDb(dir);
  const dest = path.join(mk(), "nas");
  for (const d of ["2026-11-06", "2026-11-07"]) assert.equal(cli(["run", "--db", src, "--dest", dest, "--date", d]).code, 0);
  const l = cli(["list", "--dest", dest, "--name", backupName(src)]);
  assert.equal(l.code, 0, l.err);
  assert.deepEqual(l.json.map((b) => b.date), ["20261107", "20261106"]);
  const newest = path.join(dest, backupName(src) + "-20261107.db");
  const v = cli(["verify", newest]);
  assert.equal(v.code, 0);
  assert.equal(v.json.ok, true);
  const target = path.join(mk(), "back.db");
  const rs = cli(["restore", newest, "--to", target]);
  assert.equal(rs.code, 0, rs.err);
  assert.ok(fs.existsSync(target));
  assert.equal(cli(["restore", newest, "--to", target]).code, 1, "대상 존재 → 거부");
  const buf = fs.readFileSync(newest);
  buf[buf.length - 3] ^= 0xff;
  fs.writeFileSync(newest, buf);
  const bad = cli(["verify", newest]);
  assert.equal(bad.code, 1);
  assert.equal(bad.json.reason, "hash-mismatch");
});

test("정적 검사: lib/backup.mjs·scripts/dm-backup.mjs 에 네트워크 호출이 없다(NAS 는 파일 경로로만 접근)", () => {
  const files = [path.resolve(here, "..", "lib", "backup.mjs"), CLI];
  const bad = [];
  for (const f of files) {
    assert.ok(fs.existsSync(f), `${f} 없음`);
    const s = fs.readFileSync(f, "utf8");
    if (/\bfetch\s*\(|https?:\/\/|node:(http|https|net|tls|dgram|dns)\b|\.connect\s*\(/i.test(s)) bad.push(path.basename(f));
  }
  assert.deepEqual(bad, []);
});

test("막아 둔 곳은 '보관 금지' 정책 문구로 거부하고, 이름만 비슷한 옆 폴더는 막지 않는다", async () => {
  const { backupDb } = await load();
  const dir = mk(), src = makeDb(dir), denied = path.join(dir, "deny"), now = new Date(2026, 10, 8);
  const r = backupDb({ dbPath: src, destDir: path.join(denied, "x"), denyRoots: [denied], now });
  assert.equal(r.ok, false);
  assert.match(r.error, /보관 금지/);
  assert.equal(fs.existsSync(denied), false);
  assert.equal(backupDb({ dbPath: src, destDir: path.join(dir, "deny-not"), denyRoots: [denied], now }).ok, true);
});

// ---- 검수 92: 이름이 같은 다른 DB 의 백업이 서로 덮거나 건너뛰지 않는다 ----
test("동명 DB(같은 이름·다른 폴더)는 서로 다른 사본 이름을 쓰고, 한쪽 사본 때문에 다른 쪽이 건너뛰어지지 않는다", async () => {
  const { backupDb, listBackups } = await load();
  const a = makeDb(mk(), 3), b = makeDb(mk(), 5);   // 둘 다 src.db
  assert.notEqual(backupName(a), backupName(b));
  assert.match(backupName(a), /^src-[0-9a-f]{8}$/);
  assert.equal(backupName(a), backupName(a), "같은 경로는 항상 같은 이름");
  const dest = path.join(mk(), "nas");
  const ra = backupDb({ dbPath: a, destDir: dest, now: day("2026-11-07") });
  const rb = backupDb({ dbPath: b, destDir: dest, now: day("2026-11-07") });
  assert.equal(ra.ok, true); assert.equal(rb.ok, true);
  assert.notEqual(ra.file, rb.file);
  assert.notEqual(rb.skipped, true, "다른 DB 의 오늘 사본이 있다고 건너뛰면 안 된다");
  assert.equal(listBackups(dest, backupName(a)).length, 1);
  assert.equal(listBackups(dest, backupName(b)).length, 1);
});

test("backupName: 대소문자를 무시하는 플랫폼에서만 경로를 소문자로 본다", () => {
  const upper = path.resolve("E:/Zz-NoSuch/Dm/mem.db"), lower = path.resolve("E:/zz-nosuch/dm/mem.db");
  assert.equal(backupName(upper, { caseInsensitive: true }), backupName(lower, { caseInsensitive: true }));
  assert.notEqual(backupName(upper, { caseInsensitive: false }), backupName(lower, { caseInsensitive: false }));
});
