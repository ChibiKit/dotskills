#!/usr/bin/env node
/** cli — dotskills 명령. 설치는 install.mjs 에 넘기고, 나머지(enable·disable·doctor·uninstall·migrate)는 여기서 처리한다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dotskillsHome, loadConfig, readUserConfig, resolvePortablePath, saveHomePlugin, saveUserConfig } from "./dotskills-config.mjs";
import { grokHooksFile, readJsonOrEmpty } from "./lib/hook-files.mjs";
import { confineHostEnv } from "./lib/hostless-env.mjs";
import { detectMachine, findCommand, writeMachine } from "./lib/machine.mjs";
import { disablePlugins, otherHomes, readManifest, removeOwned, restoreRegistrations } from "./lib/ownership.mjs";
import { loadLocalPlugins, loadRegistry, missingRequirements, resolveHosts, resolvePlugins } from "./lib/registry.mjs";
import { applyPlan, buildPlan, describePlan, pendingChanges, rollback } from "./migrate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
confineHostEnv();
const env = process.env, home = os.homedir(), dotHome = dotskillsHome({ env, home });
const USAGE = `dotskills <command>

  install    [--with a,b] [--without c] [--host claude] [--dry-run]
  enable     <plugin>
  disable    <plugin>
  doctor     [--json] [--discover]
  uninstall  [--dry-run] [--purge-data]
  migrate    [--dry-run | --apply | --rollback <id>] [--json]`;

class UsageError extends Error {}
/** 허용한 플래그와 위치 인자 개수만 받는다. */
function parse(args, flags, positional = 0) {
  const names = args.filter((arg) => !arg.startsWith("--")), used = args.filter((arg) => arg.startsWith("--"));
  const unknown = used.find((flag) => !flags.includes(flag));
  if (unknown) throw new UsageError(`알 수 없는 옵션: ${unknown}`);
  if (names.length !== positional) throw new UsageError(positional ? "이름 하나를 적어 주십시오" : `알 수 없는 인자: ${names.join(" ")}`);
  return { names, has: (flag) => used.includes(flag) };
}

const install = (args) => {
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs"), ...args], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

function setPlugin(args, on) {
  const { names: [name] } = parse(args, [], 1);
  const registry = loadRegistry(ROOT);
  if (!registry.has(name)) throw new UsageError(`알 수 없는 플러그인: ${name} (가능한 이름: ${[...registry.keys()].join(", ")})`);
  // config.json 은 이 데이터 폴더를 쓰는 모든 홈에 적용된다. 다른 홈이 함께 쓰면 이 홈의 것만 따로 적는다.
  const others = otherHomes({ env, home });
  let saved;
  if (others.length) saved = `${saveHomePlugin(name, on, { env, home })}, 이 홈에만 적용`;
  else {
    const config = readUserConfig({ env, home });
    config.enabledPlugins = { ...config.enabledPlugins, [name]: on };
    saved = saveUserConfig(config, { env, home });
    saveHomePlugin(name, null, { env, home });
  }
  console.log(`${name}: ${on ? "켬" : "끔"} (${saved})`);
  if (on) {
    for (const file of restoreRegistrations(name, { env, home })) console.log(`  끌 때 뺀 등록을 되돌림: ${file}`);
    for (const line of missingRequirements(registry.get(name), { env, home })) console.log(`  아직 필요한 것: ${line}`);
    if (registry.get(name).network?.length) console.log(`  이 플러그인은 밖으로 접속합니다: ${registry.get(name).network.join(", ")}`);
    console.log("dotskills install 을 실행하면 적용됩니다.");
    return 0;
  }
  const result = disablePlugins({ root: ROOT, env, home, plugins: new Set([name]) });
  report(result, false);
  return result.problems.length ? 1 : 0;
}

function report(result, dry) {
  console.log(`${dry ? "[예정] " : ""}지움: 파일 ${result.removed.length}개 · 등록을 뺀 설정 ${result.edited.length}곳`);
  for (const file of result.edited) console.log(`  설정: ${file}`);
  for (const file of result.kept) console.log(`  고친 파일이라 남김: ${file}`);
  if (result.movedDir) console.log(`  설치 전부터 있던 플러그인 파일 ${result.moved.length}개를 옮김: ${result.movedDir}`);
  if (result.backupDir) console.log(`  고치기 전 설정 사본: ${result.backupDir}`);
  for (const line of result.problems) console.error(`  문제: ${line}`);
}

function doctor(args) {
  const { has } = parse(args, ["--json", "--discover"]);
  const checks = [];
  const add = (status, name, detail) => checks.push({ status, name, detail });
  const loaded = loadConfig({ env, home, cwd: process.cwd() }), { config } = loaded;
  if (loaded.ok) add("ok", "config", fs.existsSync(loaded.files.user) ? loaded.files.user : "설정 파일 없음(기본값 사용)");
  for (const line of loaded.errors) add("fail", "config", `${line} — 고칠 때까지 자동 정리를 멈춥니다`);
  for (const line of loaded.warnings) add("warn", "config", line);
  for (const name of ["language", "hooks", "models"]) if (fs.existsSync(loaded.files.user) && loaded.ok && readUserConfig({ env, home })[name]) add("warn", "config", `${name} 은(는) 형식만 정해 둔 항목이라 아직 동작을 바꾸지 않습니다`);

  const machine = detectMachine({ env, home, discover: has("--discover") });
  if (has("--discover")) writeMachine(machine, { env, home });
  const hosts = resolveHosts({ config, env, home, detected: machine.hosts });
  add(hosts.length ? "ok" : "warn", "hosts", hosts.join(", ") || "찾은 호스트가 없습니다");
  add("ok", "machine", `${machine.os.platform} ${machine.os.arch}, RAM ${Math.round(machine.memoryBytes / 2 ** 30)}GB, 드라이브 ${machine.drives.map((drive) => drive.root).join(" ")}, 저장소 ${machine.repositories.length}개`);

  const engine = path.join(dotHome, "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
  const version = fs.existsSync(engine) ? spawnSync(engine, ["--version"], { encoding: "utf8", timeout: 10_000, windowsHide: true }) : null;
  if (!version) add("warn", "engine", `엔진 없음(tmp-clean·context 꺼짐)${findCommand("cargo", { env }) ? " — dotskills install 이 빌드합니다" : ""}`);
  else add(version.status === 0 ? "ok" : "fail", "engine", version.status === 0 ? version.stdout.trim() : `실행하지 못함: ${engine}`);

  const manifest = readManifest({ env, home }), registry = loadRegistry(ROOT);
  if (!manifest) add("warn", "install", "설치 목록이 없습니다. dotskills install 을 실행하십시오");
  else {
    const gone = manifest.files.filter((item) => !fs.existsSync(item.path));
    add(gone.length ? "warn" : "ok", "install", gone.length ? `설치한 파일 ${gone.length}개가 없습니다. dotskills install 로 다시 놓으십시오` : `파일 ${manifest.files.length}개`);
  }
  if (hosts.includes("grok") && manifest) {
    const file = grokHooksFile({ env, home }), value = readJsonOrEmpty(file);
    const commands = Object.values(value?.hooks ?? {}).flat().flatMap((group) => group?.hooks ?? []).map((hook) => String(hook?.command ?? ""));
    const gone = commands.flatMap((command) => [...command.matchAll(/"([^"]+\.(?:mjs|json))"/g)].map((match) => match[1])).filter((script) => !fs.existsSync(script));
    if (!value) add("fail", "grok hooks", `JSON 을 읽지 못했습니다: ${file}`);
    else if (!commands.length) add("warn", "grok hooks", `등록된 훅이 없습니다(${file}). dotskills install 을 실행하십시오`);
    else add(gone.length ? "warn" : "ok", "grok hooks", gone.length ? `훅이 부르는 파일이 없습니다: ${gone[0]}. dotskills install 로 다시 놓으십시오` : `훅 ${commands.length}개. 대화형 세션에서는 /hooks-trust 로 폴더를 신뢰해야 돕니다`);
  }
  const saved = loadConfig({ env, home }).config.enabledPlugins;
  for (const [name, { enabled, reason, plugin }] of resolvePlugins({ registry, config, env, home })) {
    const missing = missingRequirements(plugin, { env, home });
    // 껐다고 적혀 있어도 등록이 남아 있으면 훅은 계속 돈다.
    const left = !enabled && saved[name] === false ? disablePlugins({ root: ROOT, env, home, plugins: new Set([name]), dry: true }) : null;
    const residue = left ? [...left.edited, ...left.moved, ...left.removed] : [];
    if (residue.length) add("warn", `disabled ${name}`, `아직 ${residue.length}곳에 남아 있습니다(${residue[0]}). dotskills disable ${name} 을 실행하십시오`);
    if (!enabled) add("off", `plugin ${name}`, reason);
    // 명시적으로 켰는데 돌지 못하면 실패, 자동으로 켜진 것이면 알림이다.
    else if (missing.length) add(config.enabledPlugins[name] === true ? "fail" : "warn", `plugin ${name}`, missing.join("; "));
    else add("ok", `plugin ${name}`, reason);
  }
  const local = loadLocalPlugins({ registry, config, env, home });
  for (const plugin of local.plugins) add("ok", `plugin local/${plugin.name}`, plugin.dir);
  for (const line of local.errors) add("fail", "local plugin", line);
  for (const item of config.protectedPaths) {
    const target = item.path && resolvePortablePath(item.path, { env, home });
    if (item.path && !(target && fs.existsSync(target))) add("warn", "protectedPaths", `이 PC 에 없습니다: ${item.path}`);
    if (item.gitRootCommit && !machine.repositories.some((repo) => repo.rootCommit === item.gitRootCommit)) add("warn", "protectedPaths", `저장소를 찾지 못했습니다: ${item.gitRootCommit.slice(0, 12)}${has("--discover") ? "" : " (--discover 로 다시 찾을 수 있습니다)"}`);
  }
  const failed = checks.some((item) => item.status === "fail");
  if (has("--json")) console.log(JSON.stringify({ ok: !failed, checks }, null, 2));
  else for (const { status, name, detail } of checks) console.log(`${status.padEnd(4)}  ${name.padEnd(30)}  ${detail}`);
  return failed ? 1 : 0;
}

/** 지워도 되는 데이터 폴더인지. 잘못 가리킨 DOTSKILLS_HOME 이 홈이나 저장소를 지우게 두지 않는다. */
function purgeRefusal() {
  if (!readManifest({ env, home })) return "설치 목록이 없어 이 폴더가 dotskills 의 것인지 확인할 수 없습니다";
  const others = otherHomes({ env, home });
  if (others.length) return `다른 홈의 설치본도 이 폴더를 씁니다: ${others.join(", ")}`;
  const target = fs.realpathSync(dotHome);
  if (path.dirname(target) === target || [home, os.tmpdir(), process.cwd()].some((dir) => { const rel = path.relative(target, fs.realpathSync(dir)); return !rel.startsWith("..") && !path.isAbsolute(rel); })) return "홈·임시 폴더·작업 폴더를 품고 있습니다";
  if (fs.existsSync(path.join(target, ".git"))) return "git 저장소입니다";
  return null;
}

function uninstall(args) {
  const { has } = parse(args, ["--dry-run", "--purge-data"]);
  const dry = has("--dry-run"), refusal = has("--purge-data") ? purgeRefusal() : null;
  if (refusal) throw new Error(`데이터를 지우지 않습니다: ${refusal} (${dotHome})`);
  const result = removeOwned({ env, home, dry });
  report(result, dry);
  if (result.problems.length) return 1;
  if (!has("--purge-data")) console.log(`남겨 둠: ${dotHome} 의 결정 기록·업무일지·설정 (함께 지우려면 --purge-data)`);
  else if (dry) console.log(`[예정] 데이터 폴더를 지움: ${dotHome}`);
  else {
    fs.rmSync(dotHome, { recursive: true, force: true });
    console.log(`데이터 폴더를 지웠습니다: ${dotHome}`);
  }
  return 0;
}

async function migrate(args) {
  const at = args.indexOf("--rollback");
  if (at !== -1) {
    if (args.length !== 2 || at !== 0) throw new UsageError("--rollback 에는 이관 ID 하나만 적습니다");
    const { restored, kept } = rollback(args[1], { dotHome });
    console.log(`되돌림: 파일 ${restored.length}개`);
    for (const file of kept) console.log(`  이관 뒤 고친 파일이라 그대로 둠: ${file}`);
    console.log("결정 기록 DB 와 옛 이름 규칙(state/local.json)은 되돌리지 않습니다. 백업은 이관 기록 폴더에 있습니다.");
    return kept.length ? 1 : 0;
  }
  const { has } = parse(args, ["--dry-run", "--apply", "--json"]);
  if (has("--dry-run") && has("--apply")) throw new UsageError("--dry-run 과 --apply 는 함께 쓸 수 없습니다");
  const plan = buildPlan({ env, home, root: ROOT }), changes = pendingChanges(plan);
  if (has("--json")) console.log(JSON.stringify({ changes, markers: plan.markers, signatures: plan.signatures, covered: plan.covered, missing: plan.missing, excludes: plan.excludes.map(({ file, names }) => ({ file, names })), localState: plan.localSeed && { file: plan.localSeed.file, added: plan.localSeed.added }, config: plan.config.after, notes: plan.notes }, null, 2));
  else for (const line of describePlan(plan)) console.log(line);
  if (!has("--apply")) {
    if (!has("--json")) console.log(`\n바꿀 것 ${changes}건. 아무것도 쓰지 않았습니다. 적용하려면 dotskills migrate --apply 를 실행하십시오.`);
    return 0;
  }
  const result = await applyPlan(plan, { env });
  console.log(result.id ? `\n적용함: ${result.changes}건. 되돌리려면 dotskills migrate --rollback ${result.id}` : "\n바꿀 것이 없습니다.");
  return 0;
}

const COMMANDS = { install, enable: (args) => setPlugin(args, true), disable: (args) => setPlugin(args, false), doctor, uninstall, migrate };
const [command, ...rest] = process.argv.slice(2);
if (!command || ["--help", "-h", "help"].includes(command)) console.log(USAGE);
else if (!Object.hasOwn(COMMANDS, command)) {
  console.error(`알 수 없는 명령: ${command}\n\n${USAGE}`);
  process.exitCode = 2;
} else {
  try { process.exitCode = await COMMANDS[command](rest); } catch (error) {
    console.error(error.message);
    if (error instanceof UsageError) console.error(`\n${USAGE}`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
