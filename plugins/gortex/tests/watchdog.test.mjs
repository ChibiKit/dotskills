import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleSessionStart } from "../hooks-handlers/on-session-start.mjs";
import { limits, diagnose, watchdog, command, daemonRows } from "../scripts/watchdog.mjs";

const MiB = 2 ** 20;
test("물리 RAM 비율과 상하한, 환경변수 5개", () => {
  for (const [gb, expected] of [[16,1536],[32,1966],[64,3932],[128,7864],[256,8192]]) {
    assert.equal(limits({}, () => gb * 1024 * MiB).ram, expected);
  }
  assert.deepEqual(limits({ GORTEX_WATCHDOG_MAX_RAM_MB: "42", GORTEX_WATCHDOG_MAX_WAL_MB: "43",
    GORTEX_WATCHDOG_MAX_GOROUTINES: "44", GORTEX_WATCHDOG_LOCK_STALL_MS: "45",
    GORTEX_WATCHDOG_COOLDOWN_MS: "46" }), { ram:42, wal:43, goroutines:44, stall:45, cooldown:46 });
  assert.equal(limits({ GORTEX_WATCHDOG_MAX_RAM_MB: "-4" }, () => 0).ram, 1536);
});

const healthy = { pid: 2147483647, index_degraded: false, ready: false };
for (const [reason, fields, wal, rows] of [
  ["ram", { memory_bytes: 1536 * MiB + 1 }],
  ["ram", {}, 0, [{ rss: 1537 * MiB }]],
  ["wal", {}, 3072 * MiB + 1],
  ["goroutines", { runtime: { num_goroutine: 1001 } }],
  ["stall", { build_lane: { active: true, lock_held_ms: 600001 } }],
  ["duplicate", {}, 0, [{}, {}]],
  ["degraded", { degraded:true }],
  ["unreachable", { reachable:false }],
  ["degraded", { state: "degraded" }],
  ["unreachable", { state: "unreachable" }],
  ["status", null],
]) test("단독 이상 감지 " + reason, () => {
  assert.deepEqual(diagnose(fields && { ...healthy, ...fields }, wal, rows, limits({}, () => 0)), [reason]);
});
test("경계값과 저장소 오류, 과거 대기는 정상", () => {
  assert.deepEqual(diagnose({ ...healthy, memory_bytes: 1536 * MiB, runtime: { num_goroutine: 1000 },
    build_lane: { active: false, wait_max_ms: 999999 } }, 3072 * MiB, [], limits({}, () => 0)), []);
});

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gortex-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ["store", "cache", "memories", ".git"]) fs.mkdirSync(path.join(root, dir));
  const calls = [];
  const env = { GORTEX_HOME: root, DOTSKILLS_GORTEX_TRACKED: "1" };
  const rows = [{ pid:healthy.pid }];
  const opts = { env, now: 100, processes: () => [...rows], kill() { rows.length = 0; }, run(args) {
    calls.push(args);
    return JSON.stringify(healthy);
  }};
  return { root, opts, calls, file: name => path.join(root, name) };
}

for (const field of ["index_degraded", "index_health_error"]) {
  test(field + "만 있으면 쿨다운이 지나도 인덱스를 보존한다", t => {
    const { opts, file, calls } = setup(t);
    const files = ["", "-wal", "-shm"].map(ext => file("store/store.sqlite" + ext));
    for (const f of files) fs.writeFileSync(f, "safe");
    opts.run = args => {
      calls.push(args[1]);
      return JSON.stringify({ ...healthy, [field]: field === "index_degraded" ? true : "access denied" });
    };
    for (const now of [100, 1800101]) {
      const result = watchdog({ ...opts, now });
      assert.deepEqual(result.reasons, []);
      assert.deepEqual(result.warnings, [field]);
      for (const f of files) assert.equal(fs.readFileSync(f, "utf8"), "safe");
    }
    assert.deepEqual(calls, ["status", "status"]);
  });
}

test("현재 holder의 실측 시간이 이전 표본과 구형 락 필드보다 우선한다", () => {
  const lane = { active:true, holder:{ held_for_ms:600000 }, lock_held_ms:900000 };
  const status = { ...healthy, build_lane:lane };
  assert.deepEqual(diagnose(status, 0, [], limits({}), 900000), []);
  lane.lock_held_ms = 0;
  lane.holder.held_for_ms++;
  assert.deepEqual(diagnose(status, 0, [], limits({})), ["stall"]);
  lane.active = false;
  assert.deepEqual(diagnose(status, 0, [], limits({})), []);
});

test("실물 WAL 복구와 MISSING만 해제, 메모리·사이드카 보존", t => {
  const { opts, file, calls } = setup(t);
  const remove = ["store/store.sqlite","store/store.sqlite-wal","store/store.sqlite-shm","cache/daemon.sock","cache/daemon.pid"];
  const keep = ["store/store.sqlite.bak","cache/other.pid","memories/memo","sidecar.sqlite","sidecar.sqlite-wal","sidecar.sqlite-shm"];
  for (const name of [...remove, ...keep]) fs.writeFileSync(file(name), "safe");
  fs.truncateSync(file(remove[1]), MiB + 1);
  opts.env.GORTEX_WATCHDOG_MAX_WAL_MB = "1";
  opts.run = args => {
    calls.push(args);
    if (args[1] === "start") for (const name of remove) assert.ok(!fs.existsSync(file(name)));
    return JSON.stringify({ ...healthy, tracked_repos: [
      { path: file("gone repo"), state: "MISSING" }, { path: file("live"), state: "ok" }] });
  };
  assert.deepEqual(watchdog(opts).reasons, ["wal"]);
  assert.deepEqual(calls.map(a => a[1]), ["status","stop","start","status",file("gone repo")]);
  assert.deepEqual(calls.at(-1), ["untrack", file("gone repo"), "--confirm"]);
  for (const name of keep) assert.equal(fs.readFileSync(file(name),"utf8"), "safe");
});

test("쿨다운과 강제 점검, dry-run 무기록", t => {
  const { opts, calls } = setup(t);
  opts.env.GORTEX_WATCHDOG_COOLDOWN_MS = "50";
  watchdog({ ...opts, dryRun: true, processes: () => [{},{}] });
  watchdog(opts);
  assert.equal(watchdog({ ...opts, now:149 }).skip, "cooldown");
  watchdog({ ...opts, now:150 });
  watchdog({ ...opts, now:151, force:true });
  assert.deepEqual(calls.map(a => a[1]), Array(4).fill("status"));
});

test("종료 실패 시 DB 보존", t => {
  const { opts, file } = setup(t);
  fs.writeFileSync(file("store/store.sqlite"), "safe");
  assert.throws(() => watchdog({ ...opts, processes: () => [{pid:1},{pid:2}], kill: () => {} }), /daemon/);
  assert.equal(fs.readFileSync(file("store/store.sqlite"),"utf8"), "safe");
});

test("훅은 분리 실행하고 쿨다운 중 점검을 건너뛴다", t => {
  const { opts, root } = setup(t);
  const launches = [];
  const hook = { env: opts.env, gortexBin: "fake", spawn(bin,args,options) {
    assert.equal(options.detached,true);
    assert.equal(options.stdio,"ignore");
    return { on() {}, unref() { launches.push(args); } };
  }};
  handleSessionStart({ cwd:root }, hook);
  assert.match(launches[0][0], /watchdog.mjs$/);
  watchdog({ ...opts, now:Date.now() });
  handleSessionStart({ cwd:root }, hook);
  assert.equal(launches.filter(args => args[0].endsWith("watchdog.mjs")).length,1);
});

test("명령 제한 시간", () => {
  assert.throws(() => command(process.execPath, ["-e","setInterval(()=>{},1000)"], process.env, 100), { code:"ETIMEDOUT" });
});

test("MCP와 일반 CLI를 제외한 데몬만 판별", () => {
  assert.deepEqual(daemonRows('12 34 "/a b/gortex" daemon start\n13 56 gortex mcp\n14 77 gortex daemon status\n15 22 node gortex daemon start'),
    [{ pid:12, rss:34 * 1024 }]);
});

test("멈춘 대기열은 누적 시간이 임계치를 넘을 때만 복구한다", t => {
  const { opts } = setup(t);
  const lane = { active:true, interactive_queued:1, admitted_interactive:2 };
  opts.run = () => JSON.stringify({ ...healthy, build_lane:lane });
  assert.deepEqual(watchdog(opts).reasons, []);
  lane.admitted_interactive++;
  assert.deepEqual(watchdog({ ...opts, force:true, now:700000 }).reasons, []);
  assert.deepEqual(watchdog({ ...opts, force:true, now:1400000 }).reasons, ["stall"]);
});

test("상태 명령 시간 초과와 중복 프로세스 종료를 순서대로 처리한다", t => {
  const { opts, calls } = setup(t);
  const rows = [{ pid:321 }, { pid:322 }];
  opts.processes = () => [...rows];
  opts.kill = pid => { assert.equal(pid, rows.shift().pid); };
  opts.run = args => {
    calls.push(args[1]);
    if (calls.length <= 2) throw Object.assign(new Error(), { code:"ETIMEDOUT" });
    return JSON.stringify(healthy);
  };
  assert.deepEqual(watchdog(opts).reasons, ["duplicate","status"]);
  assert.deepEqual(calls, ["status","status","stop","start","status"]);
  assert.equal(rows.length,0);
});

test("실행 중인 점검은 강제 옵션도 건너뛰고 죽은 소유자의 락은 회수한다", t => {
  const { opts, file } = setup(t);
  fs.writeFileSync(file("watchdog.lock"), String(process.pid));
  assert.equal(watchdog({ ...opts, force:true }).skip, "busy");
  fs.writeFileSync(file("watchdog.lock"), "2147483647");
  assert.deepEqual(watchdog(opts).reasons, []);
});

test("정상 종료를 확인하지 못하면 인덱스를 지우지 않는다", t => {
  const { opts, file } = setup(t);
  fs.writeFileSync(file("store/store.sqlite"), "safe");
  opts.run = args => {
    if (args[1] === "stop") throw new Error("timeout");
    return JSON.stringify({ pid: process.pid, degraded:true });
  };
  assert.throws(() => watchdog(opts), /daemon/);
  assert.equal(fs.readFileSync(file("store/store.sqlite"),"utf8"),"safe");
});

test("복구 후 재기동이 실패해도 다음 세션에서 정리를 반복하지 않는다", t => {
  const { opts } = setup(t);
  opts.run = args => {
    if (args[1] === "start") throw new Error("start failed");
    return JSON.stringify({ ...healthy, degraded:true });
  };
  assert.throws(() => watchdog(opts), /start failed/);
  assert.equal(watchdog(opts).skip, "cooldown");
});

test("링크로 연결한 store는 정리하지 않는다", t => {
  const { opts, file } = setup(t);
  fs.rmdirSync(file("store"));
  fs.symlinkSync(file("memories"),file("store"),"junction");
  fs.writeFileSync(file("memories/store.sqlite"),"safe");
  opts.run = () => JSON.stringify({ ...healthy, degraded:true });
  assert.throws(() => watchdog(opts), /linked/);
  assert.equal(fs.readFileSync(file("memories/store.sqlite"),"utf8"),"safe");
});

test("다른 저장소 경로로 기동한 데몬은 제외한다", () => {
  const row = '22 42 gortex daemon start --backend-path "/home/other db"';
  assert.deepEqual(daemonRows(row), []);
  assert.deepEqual(daemonRows(row, "/home/other db"), [{ pid:22, rss:42*1024 }]);
});

test("꺼진 데몬은 WAL 한도를 넘어도 기동만 한다", t => {
  const { opts, file, calls } = setup(t);
  const db = ["", "-wal", "-shm"].map(ext => file("store/store.sqlite" + ext));
  for (const f of db) fs.writeFileSync(f, "safe");
  fs.truncateSync(db[1], MiB + 1);
  opts.env.GORTEX_WATCHDOG_MAX_WAL_MB = "1";
  opts.processes = () => [];
  const run = opts.run;
  opts.run = (args, timeout) => {
    if (args[1] === "start") assert.ok(timeout >= 60000);
    return run(args);
  };
  watchdog(opts);
  assert.deepEqual(calls.map(a => a[1]), ["start"]);
  for (const f of db) assert.equal(fs.readFileSync(f).subarray(0,4).toString(), "safe");
});

test("단발 status 시간 초과 뒤 정상 응답이면 DB를 유지한다", t => {
  const { opts, file, calls } = setup(t);
  fs.writeFileSync(file("store/store.sqlite"), "safe");
  opts.run = (args, timeout) => {
    calls.push([args[1], timeout]);
    if (calls.length === 1) throw new Error("timeout");
    return JSON.stringify(healthy);
  };
  assert.deepEqual(watchdog(opts).reasons, []);
  assert.deepEqual(calls, [["status",10000],["status",10000]]);
  assert.equal(fs.readFileSync(file("store/store.sqlite"),"utf8"),"safe");
});

test("실제 데몬과 detach 실행기가 겹쳐도 중복이 아니다", () => {
  const rows = daemonRows("11 22 gortex daemon start\n12 23 gortex daemon start --detach\n13 24 gortex daemon start --detach=true");
  assert.deepEqual(rows, [{pid:11,rss:22*1024}]);
  assert.deepEqual(diagnose(healthy,0,rows), []);
});

test("대기열이 빈 active lane도 처리 건수가 그대로면 정체로 판정한다", t => {
  const { opts } = setup(t);
  const lane = { active:true, interactive_queued:0, background_queued:0, admitted_interactive:1, admitted_background:0 };
  opts.run = () => JSON.stringify({ ...healthy, build_lane:lane });
  assert.deepEqual(watchdog(opts).reasons, []);
  assert.deepEqual(watchdog({ ...opts, force:true, now:600100 }).reasons, []);
  assert.deepEqual(watchdog({ ...opts, force:true, now:600101 }).reasons, ["stall"]);
});

test("연속 status 실패 후 복구하고 분리된 드라이브의 MISSING은 유지한다", t => {
  const { opts, file, calls } = setup(t);
  const db = file("store/store.sqlite");
  fs.writeFileSync(db, "safe");
  opts.startTimeout = 75000;
  opts.rootExists = () => false;
  opts.run = (args, timeout) => {
    calls.push(args[1]);
    if (calls.length <= 2) throw new Error("unreachable");
    if (args[1] === "start") assert.equal(timeout,75000);
    return JSON.stringify({ ...healthy, tracked_repos:[{ path:file("offline"), missing:true }] });
  };
  watchdog(opts);
  assert.deepEqual(calls, ["status","status","stop","start","status"]);
  assert.equal(fs.existsSync(db),false);
});

test("상태 재시도 중 데몬이 종료되면 인덱스를 보존하고 기동만 한다", t => {
  const { opts, file, calls } = setup(t);
  const db = file("store/store.sqlite");
  fs.writeFileSync(db,"safe");
  opts.processes = () => calls.length < 2 ? [{pid:healthy.pid}] : [];
  opts.run = args => {
    calls.push(args[1]);
    if (args[1] === "status") throw new Error("timeout");
  };
  watchdog(opts);
  assert.deepEqual(calls, ["status","status","start"]);
  assert.equal(fs.readFileSync(db,"utf8"),"safe");
});
