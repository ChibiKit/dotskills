#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { findGortexBin, normPath } from "../hooks-handlers/gortex-env.mjs";

const MiB = 2 ** 20;
export function limits(env = process.env, totalmem = os.totalmem) {
  function value(key, fallback) {
    const n = Number(env["GORTEX_WATCHDOG_" + key]);
    return Number.isSafeInteger(n) && n > 0 ? n : fallback;
  }
  return {
    ram: value("MAX_RAM_MB", Math.min(8192, Math.max(1536, Math.round(totalmem() * 0.06 / MiB)))),
    wal: value("MAX_WAL_MB", 3072),
    goroutines: value("MAX_GOROUTINES", 1000),
    stall: value("LOCK_STALL_MS", 600000),
    cooldown: value("COOLDOWN_MS", 1800000),
  };
}

export function diagnose(status, wal = 0, rows = [], max = limits(), stalledMs = 0) {
  const reasons = [];
  if (status?.memory_bytes > max.ram * MiB || rows.some(r => r.rss > max.ram * MiB)) reasons.push("ram");
  if (wal > max.wal * MiB) reasons.push("wal");
  if ((status?.runtime?.num_goroutine ?? status?.goroutines) > max.goroutines) reasons.push("goroutines");
  const lane = status?.build_lane;
  const heldMs = lane?.active === false ? undefined :
    lane?.holder?.held_for_ms ?? lane?.lock_held_ms ?? lane?.lock_stall_ms ?? lane?.lock_wait_ms;
  if ((heldMs ?? stalledMs) > max.stall) reasons.push("stall");
  if (rows.length > 1) reasons.push("duplicate");
  if (!status) reasons.push("status");
  else if (status.degraded || status.state === "degraded") reasons.push("degraded");
  else if (status.reachable === false || status.state === "unreachable") reasons.push("unreachable");
  return reasons;
}

// wait_max_ms is historical. An active job can stall even with no queued jobs.
function laneSample(status, previous, now) {
  const lane = status?.build_lane;
  if (!lane || !(lane.active || lane.interactive_queued || lane.background_queued)) return null;
  const key = [status.pid, lane.active, lane.admitted_interactive, lane.admitted_background].join("/");
  return { key, since: previous?.key === key ? previous.since : now };
}

export function command(bin, args, env, timeout = 5000) {
  return execFileSync(bin, args, { encoding: "utf8", env, timeout, killSignal: "SIGKILL",
    windowsHide: true, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 8 * MiB });
}

export function daemonRows(text, backend = "") {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(?:"(?:[^"]*[\\/])?gortex(?:\.exe)?"|(?:\S*[\\/])?gortex(?:\.exe)?)\s+daemon\s+start(?:\s+(.*))?\s*$/i.exec(line);
    if (!match) continue;
    const args = match[3] || "";
    if (/(?:^|\s)--detach(?:=true)?(?:\s|$)/.test(args)) continue;
    const db = /(?:^|\s)--backend-path[= ](?:"([^"]+)"|(\S+))/.exec(args);
    if (normPath(db?.[1] || db?.[2]) !== normPath(backend)) continue;
    rows.push({ pid: Number(match[1]), rss: Number(match[2]) * 1024 });
  }
  return rows;
}

function listDaemons(backend) {
  const output = process.platform === "win32"
    ? command("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
        "Get-CimInstance Win32_Process -Filter \"Name='gortex.exe' AND CommandLine LIKE '%daemon start%'\" | ForEach-Object { " +
        "if ((Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq " +
        "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { " +
        "'{0} {1} {2}' -f $_.ProcessId,([long]$_.WorkingSetSize -shr 10),$_.CommandLine }}"], process.env)
    : command("ps", ["-ww", "-U", String(process.getuid()), "-o", "pid=,rss=,args="], process.env);
  return daemonRows(output, backend);
}

function homeDir(env) {
  return path.resolve(env.GORTEX_HOME || path.join(os.homedir(), ".gortex"));
}

function readState(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "watchdog.json"), "utf8")) || {}; }
  catch { return {}; }
}

export function cooling(env, now = Date.now()) {
  const elapsed = now - readState(homeDir(env)).checked;
  return elapsed >= 0 && elapsed < limits(env).cooldown;
}

function save(root, state) {
  const target = path.join(root, "watchdog.json");
  const tmp = target + "." + process.pid + "." + Date.now() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, target);
}

function clean(root) {
  for (const dir of ["store", "cache"]) {
    if (fs.lstatSync(path.join(root, dir), { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("refusing linked " + dir);
  }
  for (const name of ["cache/daemon.sock", "cache/daemon.pid", "store/store.sqlite-wal",
    "store/store.sqlite-shm", "store/store.sqlite-journal", "store/store.sqlite"]) {
    try { fs.unlinkSync(path.join(root, name)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function acquire(lock) {
  try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (!pid || alive(pid)) return false;
    fs.unlinkSync(lock);
    fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  }
  return true;
}

function stop(run, processes, kill, before, pid) {
  try { run(["daemon", "stop"]); } catch { /* unreachable daemon */ }
  const survivors = processes();
  for (const { pid } of survivors) {
    if (!before.some(row => row.pid === pid)) throw new Error("new daemon during recovery");
    try { kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  }
  if ((survivors.length && processes().length) || alive(pid)) throw new Error("daemon still running");
}

function missingRepos(status, rootExists) {
  return (status.tracked_repos || []).filter(repo =>
    (repo.state === "MISSING" || repo.status === "MISSING" || repo.missing === true) &&
    typeof repo.path === "string" && path.isAbsolute(repo.path) &&
    rootExists(path.parse(repo.path).root) && !fs.lstatSync(repo.path, { throwIfNoEntry: false })
  ).map(repo => repo.path);
}

export function daemonConfig(env) {
  const root = homeDir(env);
  const custom = normPath(root) !== normPath(path.join(os.homedir(), ".gortex"));
  const backend = custom ? path.join(root, "store", "store.sqlite") : "";
  const socket = path.join(root, "cache", "daemon.sock");
  if (env.GORTEX_DAEMON_SOCKET && normPath(env.GORTEX_DAEMON_SOCKET) !== normPath(socket))
    throw new Error("daemon socket outside watchdog home");
  const cliEnv = custom ? { ...env, GORTEX_DAEMON_SOCKET: socket } : env;
  const startArgs = ["daemon", "start", "--detach", ...(backend ? ["--backend-path", backend] : [])];
  return { root, backend, socket, cliEnv, startArgs };
}

export function watchdog({ env = process.env, now = Date.now(), force = false, dryRun = false,
  run, processes, kill = process.kill, track, startTimeout = 60000, rootExists = fs.existsSync } = {}) {
  const { root, backend, socket, cliEnv, startArgs } = daemonConfig(env);
  const bin = findGortexBin({ env });
  if (!run && !bin) throw new Error("gortex unavailable");
  run ??= (args, timeout) => command(bin, args, cliEnv, timeout);
  const start = () => run(startArgs, startTimeout);
  processes ??= () => listDaemons(backend);
  const lock = path.join(root, "watchdog.lock");
  if (!dryRun) {
    fs.mkdirSync(root, { recursive: true });
    if (!acquire(lock)) return { skip: "busy" };
  }
  try {
    if (track && !dryRun) {
      try { run(["track", track]); } catch { /* still check daemon health */ }
    }
    if (!force && cooling(env, now)) {
      if (track && !dryRun) start();
      return { skip: "cooldown" };
    }
    let rows = processes();
    const readStatus = () => JSON.parse(run(["daemon", "status", "--format", "json"], 10000));
    let status;
    if (rows.length) {
      for (let attempt = 0; attempt < 2 && !status; attempt++) {
        try { status = readStatus(); } catch { status = null; }
      }
      // A shutdown or restart can complete during the two status timeouts.
      if (!status) {
        const current = processes();
        if (current.some(row => !rows.some(prev => prev.pid === row.pid))) return { skip: "restarted" };
        rows = current;
      }
    }
    if (!rows.length) {
      if (!dryRun) {
        start();
        save(root, { checked: now, lane: null, reasons: ["stopped"] });
      }
      return { reasons: ["stopped"], rows, dryRun };
    }
    if (status?.socket_path && normPath(status.socket_path) !== normPath(socket))
      throw new Error("unexpected daemon socket");
    const wal = fs.statSync(path.join(root, "store", "store.sqlite-wal"), { throwIfNoEntry: false })?.size || 0;
    const lane = laneSample(status, readState(root).lane, now);
    const max = limits(env);
    const reasons = diagnose(status, wal, rows, max, lane ? now - lane.since : 0);
    // Failed files can persist across rebuilds. Never rebuild on index warnings alone.
    const warnings = ["index_degraded", "index_health_error"].filter(key => status?.[key]);
    const result = { reasons, warnings, limits: max, wal, rows, dryRun };
    if (dryRun) return result;
    // A failed restart must not cause repeated index removal on every session.
    save(root, { checked: now, lane: reasons.length ? null : lane, reasons, warnings });
    if (reasons.length) {
      const pidFile = path.join(root, "cache", "daemon.pid");
      const pid = status?.pid ?? (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, "utf8")) : 0);
      stop(run, processes, kill, rows, pid);
      clean(root);
      start();
      const restarted = readStatus();
      result.untracked = [];
      for (const repo of missingRepos(restarted, rootExists)) {
        run(["untrack", repo, "--confirm"]);
        result.untracked.push(repo);
      }
    }
    return result;
  } finally {
    if (!dryRun) fs.unlinkSync(lock);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { force: { type: "boolean" }, json: { type: "boolean" },
    "dry-run": { type: "boolean" }, track: { type: "string" } } });
  try {
    const result = watchdog({ force: values.force, dryRun: values["dry-run"], track: values.track });
    console.log(values.json ? JSON.stringify(result) : result);
  } catch (error) {
    console.error(values.json ? JSON.stringify({ error: error.message }) : error.message);
    process.exitCode = 1;
  }
}
