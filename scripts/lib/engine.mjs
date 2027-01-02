import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { preflight, linkerFailure } from "./engine-toolchain.mjs";
import { engineSourceHash, fetchPrebuiltEngine } from "./engine-prebuilt.mjs";

const isBusy = error => ["EPERM", "EBUSY", "EACCES"].includes(error.code);

function renameWithRetry(source, destination, limit = 120) {
  const delay = new Int32Array(new SharedArrayBuffer(4));
  for (let retries = 0; ; retries++) {
    try {
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      if (retries >= limit || !isBusy(error)) throw error;
      Atomics.wait(delay, 0, 0, 25);
    }
  }
}

function publishEngine(fresh, file, backup, stage) {
  try {
    // A short-lived reader can also block replacement. Keep the path continuous in that case.
    renameWithRetry(fresh, file, process.platform === "win32" && backup ? 12 : undefined);
  } catch (error) {
    if (!backup || !isBusy(error)) throw error;
    // Windows에서 실행 중인 이미지의 덮어쓰기가 막혀도 기존 파일을 다른 이름으로 옮길 수 있다.
    const old = file + ".old";
    const moved = fs.existsSync(old) ? `${old}.${Date.now()}.${process.pid}` : old;
    renameWithRetry(file, moved);
    stage.moved = moved;
    renameWithRetry(fresh, file);
  }
  stage.installed = true;
}

function copyEngine(source, destination, flags = 0) {
  fs.copyFileSync(source, destination, flags);
  if (process.platform !== "win32") fs.chmodSync(destination, fs.statSync(source).mode & 0o7777);
}

const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function enginePaths(home) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  return [path.join(home, "bin", `dotskills${suffix}`), path.join(home, "bin", `dotskills.prev${suffix}`)];
}

function oldPath(file) {
  return `${file}.old-${Date.now()}-${process.pid}`;
}

function removeIfPossible(file) {
  try { fs.rmSync(file, { force: true }); } catch {}
}

function cleanOldEngines(files) {
  const dir = path.dirname(files[0]);
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return; }
  const engines = files.map(file => path.basename(file));
  for (const name of entries) {
    const match = /^(.+)\.(?:old|(?:old-(?:\d{13}-)?|old\.\d+\.|failed\.)(\d+))$/.exec(name);
    if (!match || !engines.includes(match[1])) continue;
    const writer = Number(match[2]);
    if (Number.isSafeInteger(writer) && writer > 0 && writer !== process.pid) {
      try { process.kill(writer, 0); continue; }
      catch (error) { if (error.code !== "ESRCH") continue; }
    }
    try { fs.unlinkSync(path.join(dir, name)); }
    catch (error) { if (error.code !== "ENOENT") console.warn(`engine cleanup: ${error.message}`); }
  }
}

function rollbackEngine(file, backup, stage) {
  const restore = stage.moved || backup;
  if (!stage.installed) {
    if (stage.moved) renameWithRetry(stage.moved, file);
    return;
  }
  const failed = file + ".failed." + process.pid;
  renameWithRetry(file, failed);
  try {
    if (restore) renameWithRetry(restore, file);
  } catch (error) {
    renameWithRetry(failed, file);
    throw error;
  }
  removeIfPossible(failed);
}

function installTierEngine(source) {
  const [destination, prev] = enginePaths(path.join(os.homedir(), ".dotskills-tier"));
  const fresh = `${destination}.new-${process.pid}`;
  const prevFresh = `${prev}.new-${process.pid}`;
  const currentBackup = oldPath(destination), prevBackup = oldPath(prev);
  const currentStage = {}, prevStage = {};
  let hadPrev = false, replacingEngine = false;
  let keepCurrentBackup = false, keepPrevBackup = false;
  try {
    let stat;
    try { stat = fs.lstatSync(destination); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      console.log(`훅 엔진 자리 없음 — 건너뜀: ${destination}`);
      return true;
    }
    if (!stat.isFile()) {
      console.error(`tier-engine-not-file: ${destination} 가 파일이 아닙니다`);
      console.error("다음 할 일: 훅 엔진 경로를 확인하십시오");
      return false;
    }
    if (fs.realpathSync.native(source) === fs.realpathSync.native(destination)) {
      console.log(`훅 엔진 같은 위치 — 중복 갱신 건너뜀: ${destination}`);
      return true;
    }
    copyEngine(source, fresh);
    copyEngine(destination, prevFresh);
    copyEngine(prevFresh, currentBackup);
    try {
      if (!fs.lstatSync(prev).isFile()) throw new Error(`기존 경로가 파일이 아니다: ${prev}`);
      copyEngine(prev, prevBackup);
      hadPrev = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    publishEngine(prevFresh, prev, hadPrev && prevBackup, prevStage);
    replacingEngine = true;
    publishEngine(fresh, destination, currentBackup, currentStage);
    console.log(`훅 엔진 갱신: ${destination} (${fs.statSync(destination).size} bytes)`);
    const sourceHash = hash(source);
    if (sourceHash !== hash(destination)) {
      throw new Error(`tier-engine-mismatch: ${destination} 의 판이 ~/.dotskills 와 다릅니다`);
    }
    cleanOldEngines([destination, prev]);
    console.log(`엔진 판 일치: sha256 ${sourceHash}`);
    return true;
  } catch (error) {
    if (currentStage.installed || currentStage.moved) {
      try { rollbackEngine(destination, currentBackup, currentStage); }
      catch (restoreError) {
        // 이름 되돌리기가 막혀도 빈 자리에 바이트를 복원할 수 있는지 확인한다.
        try {
          fs.copyFileSync(currentBackup, destination, fs.constants.COPYFILE_EXCL);
          if (process.platform !== "win32") fs.chmodSync(destination, fs.statSync(currentBackup).mode & 0o7777);
          removeIfPossible(currentBackup);
        } catch {
          keepCurrentBackup = true;
          console.error(`엔진 복원 실패: ${restoreError.message}: ${destination} (백업: ${currentBackup})`);
        }
      }
    }
    if (prevStage.installed || prevStage.moved) {
      try {
        rollbackEngine(prev, hadPrev && prevBackup, prevStage);
      } catch (restoreError) {
        if (hadPrev) {
          keepPrevBackup = true;
          console.error(`엔진 복원 실패: ${restoreError.message}: ${prev} (백업: ${prevBackup})`);
        }
      }
    }
    if (replacingEngine && isBusy(error)) {
      console.error(`tier-engine-locked: ${destination} 가 실행 중이라 덮어쓸 수 없습니다`);
      console.error("다음 할 일: 훅 엔진을 쓰는 세션을 모두 닫고 node scripts/install.mjs 를 다시 실행하십시오");
    } else {
      console.error(`tier-engine-failed: ${error.message}: ${destination}`);
    }
    return false;
  } finally {
    for (const file of [fresh, prevFresh]) removeIfPossible(file);
    if (!keepCurrentBackup) removeIfPossible(currentBackup);
    if (!keepPrevBackup) removeIfPossible(prevBackup);
  }
}

export function restorePrevEngine(home, reason) {
  if (typeof reason !== "string" || !reason.trim()) return false;
  const [current, prev] = enginePaths(path.resolve(home));
  if (!fs.existsSync(prev)) { console.error(`prev 엔진이 없습니다: ${prev}`); return false; }
  const files = [current, prev];
  const fresh = files.map(file => `${file}.restore-new-${process.pid}`);
  const backup = files.map(file => `${file}.old-${process.pid}`);
  const installed = [false, false], preserve = [false, false];
  try {
    for (let i = 0; i < files.length; i++) {
      if (!fs.lstatSync(files[i]).isFile()) throw new Error(`엔진 경로가 파일이 아닙니다: ${files[i]}`);
      copyEngine(files[i], backup[i]);
    }
    copyEngine(prev, fresh[0]);
    copyEngine(current, fresh[1]);
    for (let i = 0; i < files.length; i++) {
      renameWithRetry(fresh[i], files[i]);
      installed[i] = true;
    }
    const log = path.join(path.resolve(home), "state", "guard-recovery.log");
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.appendFileSync(log, JSON.stringify({ action: "restore-prev-engine", reason, at: new Date().toISOString(), user: os.userInfo().username }) + "\n");
    return true;
  } catch (error) {
    for (let i = files.length - 1; i >= 0; i--) {
      if (!installed[i]) continue;
      try { renameWithRetry(backup[i], files[i]); }
      catch (rollbackError) {
        preserve[i] = true;
        console.error(`엔진 복원 실패: ${rollbackError.message}: ${files[i]} (백업: ${backup[i]})`);
      }
    }
    console.error(`prev 엔진 복구 실패: ${error.message}`);
    return false;
  } finally {
    for (const file of [...fresh, ...backup.filter((_, i) => !preserve[i])]) {
      try { fs.rmSync(file, { force: true }); } catch {}
    }
  }
}

/** cargo 로 빌드한다. { file } | { missing } (cargo 를 실행할 수 없음) | { error } */
function buildEngine({ root, home, env }) {
  const manifest = path.join(root, "engine", "Cargo.toml");
  const target = env.CARGO_TARGET_DIR || path.join(home, "build", "engine");
  const name = process.platform === "win32" ? "dotskills.exe" : "dotskills";
  const targetRoot = path.resolve(root, target);
  const artifact = path.join(targetRoot, "release", name);
  const candidates = () => {
    if (!fs.existsSync(targetRoot)) return [];
    return fs.readdirSync(targetRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name !== "release")
      .map(entry => path.join(targetRoot, entry.name, "release", name));
  };
  const cargo = env.DOTSKILLS_CARGO || "cargo";
  const script = /\.(?:js|mjs|cjs)$/i.test(cargo);
  const run = args => spawnSync(script ? process.execPath : cargo, script ? [cargo, ...args] : args, {
    cwd: root, env: cargoEnv, encoding: "utf8",
    timeout: 30 * 60 * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  const cargoEnv = { ...env, CARGO_TARGET_DIR: target };
  delete cargoEnv.CARGO_BUILD_TARGET;
  if (script) {
    try { fs.accessSync(path.resolve(root, cargo), fs.constants.R_OK); }
    catch (error) { return { missing: error.message }; }
  } else {
    const probe = run(["--version"]);
    if (probe.error?.code === "ENOENT") return { missing: probe.error.message };
    const error = preflight({ env, cwd: root });
    if (error) return { error };
  }
  try { for (const file of [artifact, ...candidates()]) fs.rmSync(file, { force: true }); }
  catch (error) { return { error: `엔진 설치 실패: ${error.message}: ${artifact}` }; }
  const result = run(["build", "--release", "--locked", "--manifest-path", manifest]);
  if (result.error) {
    if (result.error.code === "ENOENT") return { missing: result.error.message };
    return { error: `엔진 빌드 실패: cargo 를 실행할 수 없다 (${result.error.message})` };
  }
  if (result.status !== 0) {
    const error = linkerFailure([result.stderr, result.stdout].join("\n"));
    if (error) return { error };
    const tail = (result.stderr || "").split(/\r?\n/).filter(line => line.trim()).slice(-5).join("\n");
    return { error: `엔진 빌드 실패(종료 ${result.status}): ${tail}` };
  }
  try {
    if (fs.existsSync(artifact)) return { file: artifact };
    const found = candidates().filter(file => fs.existsSync(file));
    if (found.length === 1) return { file: found[0] };
    return { error: found.length ? `엔진 빌드 실패: 산출물이 여러 곳: ${found.join(", ")}` : `엔진 빌드 실패: 산출물이 없다: ${artifact}` };
  } catch (error) { return { error: `엔진 설치 실패: ${error.message}: ${targetRoot}` }; }
}

/** 어느 소스로 만든 어느 실행 파일을 놓았는지의 기록. 둘 다 지금과 같을 때만 다시 만들지 않는다. */
const stampFile = home => path.join(home, "state", "engine-build.json");

function writeStamp(home, sourceHash) {
  const file = stampFile(home), fresh = `${file}.new-${process.pid}`;
  try {
    fs.writeFileSync(fresh, `${JSON.stringify({ sourceHash, binaryHash: hash(enginePaths(home)[0]) }, null, 2)}\n`);
    renameWithRetry(fresh, file);
  } catch (error) {
    removeIfPossible(fresh);
    console.warn(`엔진 기록을 남기지 못해 다음 설치에서 다시 빌드합니다: ${error.message}`);
  }
}

/** 백업에서 되살린 파일처럼 실행 권한이 빠졌으면 되돌린다. 바이트가 같다고 확인한 엔진만 넘긴다. 되돌리지 못하면 false 라 새로 놓는다. */
function ensureExecutable(file) {
  if (process.platform === "win32") return true;
  try {
    try { fs.accessSync(file, fs.constants.X_OK); }
    catch { fs.chmodSync(file, fs.statSync(file).mode | 0o111); fs.accessSync(file, fs.constants.X_OK); }
    return true;
  } catch { return false; }
}

/** 놓여 있는 엔진이 이 소스로 만든 그대로인지. 기록·파일을 읽지 못하거나 실행되지 않으면 다시 만든다. */
function isCurrentEngine({ root, home, env, sourceHash, verifyVersion }) {
  const [destination] = enginePaths(home);
  try {
    const stamp = JSON.parse(fs.readFileSync(stampFile(home), "utf8"));
    if (stamp.sourceHash !== sourceHash || !fs.lstatSync(destination).isFile() || stamp.binaryHash !== hash(destination)) return false;
    // 같은 소스의 다른 체크아웃에서 설치했으면 repo-path 도 함께 바꿔야 하므로 처음부터 놓는다.
    if (fs.readFileSync(path.join(home, "state", "repo-path"), "utf8").trim() !== path.resolve(root)) return false;
    if (!ensureExecutable(destination)) return false;
    verifyVersion(destination, root, env);
    return true;
  } catch { return false; }
}

/**
 * 소스가 그대로면 놓인 엔진을 쓰고, 아니면 검증한 릴리스 실행 파일 → cargo 빌드 순으로 엔진을 놓는다.
 * 둘 다 없으면 JS 플러그인만으로 설치를 마친다. 컴파일이 실패한 것은 그대로 실패(false)다.
 * force 면 언제나 cargo 로 새로 빌드한다. 릴리스는 보지도 않는다. DOTSKILLS_CARGO 로 cargo 를 직접 고른 때도 그것으로 빌드하라는 뜻이라 건너뛰지 않는다.
 */
export function installEngine({ root, home, env, dry, force = false, reuse = !env.DOTSKILLS_CARGO, verifyVersion = verifyWindowsEngine, verifyPrebuilt = verifyEngine, download }) {
  if (!fs.existsSync(path.join(root, "engine", "Cargo.toml"))) {
    console.log("엔진 단계 건너뜀: engine/Cargo.toml 없음");
    return true;
  }
  if (dry) {
    console.log("엔진 빌드(건너뜀: --dry-run)");
    return true;
  }
  home = path.resolve(home);
  // 빌드 전에 잰다. 빌드하는 사이 소스가 바뀌면 다음 설치에서 해시가 달라 다시 빌드한다.
  const sourceHash = engineSourceHash(root);
  if (reuse && !force && isCurrentEngine({ root, home, env, sourceHash, verifyVersion })) {
    const [destination] = enginePaths(home), [tier] = enginePaths(path.join(os.homedir(), ".dotskills-tier"));
    console.log(`엔진 소스가 그대로라 다시 빌드하지 않습니다: ${destination} (새로 놓으려면 --force)`);
    // 이미 같은 훅 엔진을 다시 놓으면 직전 판(prev)을 잃는다.
    if (fs.existsSync(tier) && fs.statSync(tier).isFile() && hash(tier) === hash(destination) && ensureExecutable(tier)) return true;
    return installTierEngine(destination);
  }
  const publish = built => {
    const ok = publishBuilt({ root, home, built, env, verifyVersion });
    if (ok) writeStamp(home, sourceHash);
    return ok;
  };
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "dotskills-engine-"));
  try {
    let prebuilt = force ? { reason: "--force 는 릴리스를 쓰지 않습니다" } : fetchPrebuiltEngine({ root, env, stage, download });
    if (prebuilt.file) {
      // 해시가 맞아도 이 PC 에서 돌지 않을 수 있다(오래된 glibc 등). 놓기 전에 한 번 실행해 본다.
      try { verifyPrebuilt(prebuilt.file, root, env); }
      catch (error) { prebuilt = { reason: `릴리스 실행 파일이 이 PC 에서 돌지 않습니다(${error.message})`, rejected: true }; }
    }
    if (prebuilt.file) {
      console.log(`엔진 릴리스 ${prebuilt.version} 검증: sha256 ${prebuilt.sha256}`);
      return publish(prebuilt.file);
    }
    if (prebuilt.rejected) console.warn(`릴리스 엔진을 쓰지 않습니다: ${prebuilt.reason}`);
    const built = buildEngine({ root, home, env });
    if (built.error) {
      console.error(built.error);
      return false;
    }
    if (built.missing) {
      console.log(`엔진 없이 설치합니다: ${prebuilt.reason}, cargo 도 실행할 수 없습니다(${built.missing}).`);
      console.log("  꺼지는 기능: tmp-clean, context. 켜려면 https://rustup.rs 로 Rust 를 설치하고 다시 실행하십시오.");
      if (fs.existsSync(enginePaths(home)[0])) console.log("  전에 설치한 엔진은 그대로 둡니다.");
      return true;
    }
    return publish(built.file);
  } finally {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* tmp-clean 이 지운다. */ }
  }
}

function verifyWindowsEngine(file, root, env) {
  if (process.platform === "win32") verifyEngine(file, root, env);
}

function verifyEngine(file, root, env) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const result = spawnSync(file, ["--version"], { env, encoding: "utf8", timeout: 10000, windowsHide: true });
  if (!version || result.status !== 0 || result.stdout.trim() !== `dotskills ${version}`) {
    throw new Error(`engine version mismatch: expected ${version}, got ${result.error?.message || result.stdout?.trim() || result.stderr?.trim().split("\n")[0]}`);
  }
}

function publishBuilt({ root, home, built, env, verifyVersion }) {
  const [destination, prev] = enginePaths(home);
  const repoPath = path.join(home, "state", "repo-path");
  let current = destination;
  const files = [prev, destination, repoPath];
  const fresh = files.map(file => `${file}.new-${process.pid}`);
  fresh[1] = `${destination}.new.${process.pid}`;
  const backup = files.map(oldPath);
  const saved = files.map(() => false);
  const stages = files.map(() => ({}));
  const preserveBackup = files.map(() => false);
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    current = repoPath;
    fs.mkdirSync(path.dirname(repoPath), { recursive: true });
    fs.writeFileSync(fresh[2], `${path.resolve(root)}\n`);
    current = destination;
    copyEngine(built, fresh[1], fs.constants.COPYFILE_EXCL);
    if (hash(fresh[1]) !== hash(built)) throw new Error("engine copy checksum mismatch");
    verifyVersion(fresh[1], root, env);
    const hasCurrent = fs.existsSync(destination);
    if (hasCurrent) {
      if (!fs.lstatSync(destination).isFile()) throw new Error("기존 경로가 파일이 아니다");
      copyEngine(destination, fresh[0]);
    }
    for (let i = 0; i < files.length; i++) {
      if (i === 0 && !hasCurrent) continue;
      current = files[i];
      if (fs.existsSync(files[i])) {
        if (!fs.lstatSync(files[i]).isFile()) throw new Error("기존 경로가 파일이 아니다");
        copyEngine(files[i], backup[i]);
        saved[i] = true;
      }
      if (i < 2) {
        publishEngine(fresh[i], files[i], saved[i] && backup[i], stages[i]);
      } else {
        renameWithRetry(fresh[i], files[i]);
        stages[i].installed = true;
      }
    }
    console.log(`엔진 설치: ${destination} (${fs.statSync(destination).size} bytes)`);
    cleanOldEngines([destination, prev]);
    return installTierEngine(destination);
  } catch (error) {
    for (let i = files.length - 1; i >= 0; i--) {
      try {
        rollbackEngine(files[i], saved[i] && backup[i], stages[i]);
      } catch (rollbackError) {
        preserveBackup[i] = saved[i];
        const backupInfo = preserveBackup[i] ? ` (백업: ${backup[i]})` : "";
        console.error(`엔진 복원 실패: ${rollbackError.message}: ${files[i]}${backupInfo}`);
      }
    }
    console.error(`엔진 설치 실패: ${error.message}: ${current}`);
    return false;
  } finally {
    for (const file of [...fresh, ...backup.filter((_, i) => !preserveBackup[i])]) {
      try { fs.rmSync(file, { force: true }); } catch {}
    }
  }
}
