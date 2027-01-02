/** doctor — 설정·호스트·엔진·설치 목록·훅·플러그인이 제대로 있는지 알린다. */
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { loadConfig, readUserConfig, resolvePortablePath } from "../dotskills-config.mjs";
import { grokHooksFile, readJsonOrEmpty } from "../lib/hook-files.mjs";
import { t } from "../lib/cli-i18n.mjs";
import { inspectInstructions } from "../lib/instruction-findings.mjs";
import { describeReport, instructionReport, summaryCheck } from "../lib/instruction-report.mjs";
import { detectMachine, findCommand, writeMachine } from "../lib/machine.mjs";
import { disablePlugins, readManifest } from "../lib/ownership.mjs";
import { loadLocalPlugins, loadRegistry, missingRequirements, resolveHosts, resolvePlugins } from "../lib/registry.mjs";
import { inspectWorkflowHooks } from "../lib/workflow-hooks.mjs";
import { engineFile, env, home, parse, ROOT, UsageError } from "./context.mjs";

export function doctor(args) {
  const { has } = parse(args, ["--json", "--discover", "--instructions"]);
  // --discover 는 찾은 것을 적어 둔다. 지시 파일 진단은 아무것도 쓰지 않는다고 약속한다.
  if (has("--instructions") && has("--discover")) throw new UsageError(t("args.exclusive", { a: "--instructions", b: "--discover" }));
  const checks = [];
  const add = (status, name, detail) => checks.push({ status, name, detail });
  const state = inspectInstructions({ home, env }), report = instructionReport(state, { home });
  add(...summaryCheck(state));
  if (has("--instructions")) {
    // 나머지 점검은 하지 않는다. PC 감지가 띄우는 PowerShell 은 홈에 빈 프로필 폴더를 만들 수 있다.
    const ok = checks[0].status !== "fail";
    if (has("--json")) console.log(JSON.stringify({ ok, checks, instructions: report }, null, 2));
    else for (const line of describeReport(report)) console.log(line);
    return ok ? 0 : 1;
  }
  const loaded = loadConfig({ env, home, cwd: process.cwd() }), { config } = loaded;
  if (loaded.ok) add("ok", "config", fs.existsSync(loaded.files.user) ? loaded.files.user : t("doctor.noConfig"));
  for (const line of loaded.errors) add("fail", "config", t("doctor.configError", { line }));
  for (const line of loaded.warnings) add("warn", "config", line);
  for (const name of ["language", "hooks", "models"]) if (fs.existsSync(loaded.files.user) && loaded.ok && readUserConfig({ env, home })[name]) add("warn", "config", t("doctor.reserved", { name }));

  const machine = detectMachine({ env, home, discover: has("--discover") });
  if (has("--discover")) writeMachine(machine, { env, home });
  const hosts = resolveHosts({ config, env, home, detected: machine.hosts });
  add(hosts.length ? "ok" : "warn", "hosts", hosts.join(", ") || t("doctor.noHosts"));
  add("ok", "machine", t("doctor.machine", { os: `${machine.os.platform} ${machine.os.arch}`, memory: Math.round(machine.memoryBytes / 2 ** 30), drives: machine.drives.map((drive) => drive.root).join(" "), repositories: machine.repositories.length }));

  const version = fs.existsSync(engineFile) ? spawnSync(engineFile, ["--version"], { encoding: "utf8", timeout: 10_000, windowsHide: true }) : null;
  if (!version) add("warn", "engine", t("doctor.noEngine") + (findCommand("cargo", { env }) ? t("doctor.canBuild") : ""));
  else add(version.status === 0 ? "ok" : "fail", "engine", version.status === 0 ? version.stdout.trim() : t("doctor.engineFails", { file: engineFile }));

  const manifest = readManifest({ env, home }), registry = loadRegistry(ROOT);
  if (!manifest) add("warn", "install", t("doctor.noManifest"));
  else {
    const gone = manifest.files.filter((item) => !fs.existsSync(item.path));
    add(gone.length ? "warn" : "ok", "install", gone.length ? t("doctor.filesGone", { count: gone.length }) : t("doctor.files", { count: manifest.files.length }));
  }
  if (hosts.includes("grok") && manifest) {
    const file = grokHooksFile({ env, home }), value = readJsonOrEmpty(file);
    const commands = Object.values(value?.hooks ?? {}).flat().flatMap((group) => group?.hooks ?? []).map((hook) => String(hook?.command ?? ""));
    const gone = commands.flatMap((command) => [...command.matchAll(/"([^"]+\.(?:mjs|json))"/g)].map((match) => match[1])).filter((script) => !fs.existsSync(script));
    if (!value) add("fail", "grok hooks", t("doctor.badJson", { file }));
    else if (!commands.length) add("warn", "grok hooks", t("doctor.noHooks", { file }));
    else add(gone.length ? "warn" : "ok", "grok hooks", gone.length ? t("doctor.hookFileGone", { file: gone[0] }) : t("doctor.hooks", { count: commands.length }));
  }
  const saved = loadConfig({ env, home }).config.enabledPlugins, resolved = resolvePlugins({ registry, config, env, home });
  if (manifest && resolved.get("verify-harness")?.enabled) {
    const runs = version?.status === 0;
    for (const { status, name, detail } of inspectWorkflowHooks({ root: ROOT, home, env, hosts, engine: runs ? engineFile : null, version: runs ? version.stdout.trim() : "" })) add(status, name, detail);
  }
  for (const [name, { enabled, reason, plugin }] of resolved) {
    const missing = missingRequirements(plugin, { env, home });
    // 껐다고 적혀 있어도 등록이 남아 있으면 훅은 계속 돈다.
    const left = !enabled && saved[name] === false ? disablePlugins({ root: ROOT, env, home, plugins: new Set([name]), dry: true }) : null;
    const residue = left ? [...left.edited, ...left.moved, ...left.removed] : [];
    if (residue.length) add("warn", `disabled ${name}`, t("doctor.residue", { count: residue.length, first: residue[0], name }));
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
    if (item.path && !(target && fs.existsSync(target))) add("warn", "protectedPaths", t("doctor.notHere", { path: item.path }));
    if (item.gitRootCommit && !machine.repositories.some((repo) => repo.rootCommit === item.gitRootCommit)) add("warn", "protectedPaths", t("doctor.noRepository", { commit: item.gitRootCommit.slice(0, 12) }) + (has("--discover") ? "" : t("doctor.tryDiscover")));
  }
  const failed = checks.some((item) => item.status === "fail");
  if (has("--json")) console.log(JSON.stringify({ ok: !failed, checks, instructions: report }, null, 2));
  else for (const { status, name, detail } of checks) console.log(`${status.padEnd(4)}  ${name.padEnd(30)}  ${detail}`);
  return failed ? 1 : 0;
}
