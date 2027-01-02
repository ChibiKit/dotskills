#!/usr/bin/env node
/**
 * install — 이 저장소의 플러그인을 이 PC 의 호스트(Claude Code·Codex·Antigravity·OpenCode·Grok CLI)에 설치한다.
 *
 * Claude Code 에는 `~/.claude/skills/<이름>` 으로 복사한다. 이 폴더는 `@skills-dir` 플러그인으로 자동 등록되므로
 * 고친 내용이 다음 세션에 바로 돈다. 같은 이름이 마켓플레이스로도 깔려 있으면 마켓플레이스 쪽이 이기고 이 사본은 로드되지 않는다.
 * Codex 는 훅을 플러그인으로만 받으므로 마켓플레이스로 설치한다.
 *
 *   node scripts/install.mjs --dry-run          무엇을 바꿀지만 본다
 *   node scripts/install.mjs                    설치
 *   node scripts/install.mjs --with a,b         이번 실행에만 켠다(--without 은 끈다)
 *   node scripts/install.mjs --host claude      그 호스트에만 설치한다
 *   node scripts/install.mjs --force            로컬이 더 새것이어도 덮어쓴다
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { dotskillsHome, loadConfig, loadLocalState } from "./dotskills-config.mjs";
import { SESSION_PLUGINS } from "./hook-bridge.mjs";
import { codexHomes, enabledCodexPlugins } from "./lib/codex-homes.mjs";
import { codexCommand, findCodex } from "./lib/codex-launch.mjs";
import { syncCodexPlugins } from "./lib/codex-sync.mjs";
import { t } from "./lib/cli-i18n.mjs";
import { installContextModeHooks } from "./lib/context-mode-install.mjs";
import { copyPlugins } from "./lib/copy-plugins.mjs";
import { installEngine, restorePrevEngine } from "./lib/engine.mjs";
import { installGortex } from "./lib/gortex-install.mjs";
import { engineCodec } from "./lib/hooks/mode.mjs";
import { HostConfigPatch, writtenRecords } from "./lib/host-config-patch.mjs";
import { confineHostEnv } from "./lib/hostless-env.mjs";
import { retireLegacyDecisionHooks } from "./lib/legacy-decision-hooks.mjs";
import { checkWriteTarget, grokHooksFile, stageOpenCode, discoverAgyConfigDirs } from "./lib/hook-files.mjs";
import { seedLocalState } from "./lib/local-defaults.mjs";
import { detectMachine, writeMachine } from "./lib/machine.mjs";
import { installMasterPrompt } from "./lib/master-prompt-install.mjs";
import { claimReplaced, collectOwned, disablePlugins, ownedChecker, readManifest, removeOwned, snapshotForeign, writeHookRecords, writeManifest } from "./lib/ownership.mjs";
import { installPluginHooks } from "./lib/plugin-hooks-install.mjs";
import { syncTmpcleanProtect } from "./lib/protect-discover.mjs";
import { installPushCleanupHooks } from "./lib/push-cleanup-install.mjs";
import { hostSkillRoots, loadLocalPlugins, loadRegistry, missingRequirements, resolveHosts, resolvePlugins, RETIRED_PLUGINS } from "./lib/registry.mjs";
import { installStandaloneSkill } from "./lib/standalone-skill-install.mjs";
import { installTierGuardHooks } from "./lib/tier-guard-install.mjs";

const SCRIPT = fileURLToPath(import.meta.url), ROOT = path.resolve(path.dirname(SCRIPT), "..");
const FLAGS = ["--dry-run", "--force", "--skip-gortex-download", "--prune-project-rules"];
const LISTS = ["--with", "--without", "--host"];

// 커서 호스트마다 복사하지 않고 링크로 함께 쓰는 스킬.
const SHARED_SKILLS = new Set(["impeccable"]);

/**
 * 설치하고 종료 코드를 돌려준다. `dotskills install` 은 이 함수를 같은 프로세스에서 부른다.
 * options.env 를 주면 부른 쪽이 고른 값이므로 CODEX_HOME 같은 호스트 폴더를 그대로 쓴다.
 * 물려받은 process.env 는 임시 홈 밖을 가리키는 값을 설치하는 동안만 빼고, 끝나면 되돌린다.
 */
export async function install(args, { env, home = os.homedir() } = {}) {
  if (env) return run(args, env, home);
  const before = { ...process.env }, dropped = confineHostEnv({ home });
  try { return await run(args, process.env, home); } finally { for (const name of dropped) process.env[name] = before[name]; }
}

async function run(args, env, home) {
  const dotHome = dotskillsHome({ env, home });
  if (args.includes("--restore-prev-engine") || args.includes("--reason")) {
    if (args.length !== 3 || args[0] !== "--restore-prev-engine" || args[1] !== "--reason" || !args[2].trim()) {
      console.error(t("install.restoreUsage"));
      return 2;
    }
    return restorePrevEngine(dotHome, args[2]) ? 0 : 1;
  }

  const flags = new Set(), lists = {};
  for (let i = 0; i < args.length; i++) {
    if (FLAGS.includes(args[i])) flags.add(args[i]);
    else if (LISTS.includes(args[i]) && args[i + 1] && !args[i + 1].startsWith("--")) lists[args[i]] = [...(lists[args[i]] ?? []), ...args[++i].split(",").map((name) => name.trim()).filter(Boolean)];
    else {
      console.error(t("install.badOption", { option: args[i] }));
      return 1;
    }
  }
  const dry = flags.has("--dry-run"), force = flags.has("--force");
  const say = (line) => console.log(`${dry ? t("report.planned") : ""}${line}`);

  // doctor 와 같은 설정을 본다: 사용자 설정에, 지금 폴더가 속한 프로젝트의 설정을 더한 것.
  const { ok: configOk, errors: configErrors, warnings: configWarnings, config, files: configFiles } = loadConfig({ env, home, cwd: process.cwd() });
  if (!configOk) {
    console.error(t("install.badConfig"));
    for (const line of configErrors) console.error(`  ${line}`);
    return 2;
  }

  if (configFiles.project) console.log(t("install.projectConfig", { file: configFiles.project }));
  for (const line of configWarnings) console.log(`  ${line}`);

  // 개인 저장소에만 있는 설치 단계. 공개판에는 파일이 없으므로 건너뛴다.
  const privateModule = async (name) => {
    const file = path.join(ROOT, "scripts", "lib", name);
    return fs.existsSync(file) ? import(pathToFileURL(file).href) : null;
  };

  const registry = loadRegistry(ROOT);
  const machine = detectMachine({ env, home });
  let hosts, resolved;
  try {
    hosts = resolveHosts({ config, only: lists["--host"], home, env, detected: machine.hosts });
    resolved = resolvePlugins({ registry, config, withNames: lists["--with"], withoutNames: lists["--without"], home, env });
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  const isEnabled = (name) => resolved.get(name)?.enabled === true;
  const journal = isEnabled("project-journal");
  const openCodeConfig = path.join(env.OPENCODE_CONFIG_DIR || path.join(home, ".config", "opencode"), "opencode.json");
  try {
    const preview = new HostConfigPatch({ dry: true });
    const targets = {
      claude: [path.join(env.CLAUDE_HOME || path.join(home, ".claude"), "settings.json")],
      codex: codexHomes({ home, env }).map(dir => path.join(dir, "hooks.json")),
      antigravity: discoverAgyConfigDirs({ home, env }).map(dir => path.join(dir, "hooks.json")),
      grok: [grokHooksFile({ home, env })],
      opencode: [openCodeConfig],
    };
    const roots = hostSkillRoots({ home, env });
    for (const host of hosts) for (const dir of roots[host]) checkWriteTarget(path.join(dir, "SKILL.md"));
    if (hosts.includes("opencode")) checkWriteTarget(path.join(path.dirname(openCodeConfig), "plugins", "index.js"));
    for (const host of hosts) for (const file of targets[host]) {
      checkWriteTarget(file);
      if (host === "opencode") stageOpenCode({ configs: preview, file, dry: true });
      else preview.editJson(file, () => {});
    }
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  if (isEnabled("master-prompt")) {
    const check = installMasterPrompt({ root: ROOT, home, env, hosts, journal, dry: true, pruneProjectRules: flags.has("--prune-project-rules") });
    if (!check.ok) {
      for (const note of check.notes) console.error(note);
      return 1;
    }
  }
  if (!dry) seedLocalState({ root: ROOT, env, home });
  if (!dry) writeMachine(machine, { env, home });

  console.log(t("install.hosts", { hosts: hosts.join(", ") || t("install.noHosts") }));
  console.log(t("install.plugins", { names: [...resolved].filter(([, item]) => item.enabled).map(([name]) => name).join(", ") }));
  for (const [name, { enabled, reason }] of resolved) if (!enabled) console.log(t("install.skippedPlugin", { name, reason }));

  // 호스트 설정은 여기에 모았다가 훅 등록이 끝난 자리에서 파일마다 한 번만 쓴다.
  const missing = [openCodeConfig, ...[...codexHomes({ home, env }), ...discoverAgyConfigDirs({ home, env })]
    .map(dir => path.join(dir, "hooks.json"))].filter(file => !fs.existsSync(file));
  const configs = new HostConfigPatch({ dry, codec: engineCodec({ home, env }) });
  const common = { root: ROOT, home, env, dry, hosts, configs };
  let code = 0;
  const failed = () => { code = 1; };
  /** 설치 단계 하나를 돌리고 그 결과를 적는다. 한 단계의 실패가 다음 단계를 막지 않는다. */
  const step = (result) => {
    for (const line of result.notes) say(line);
    if (result.ok === false) failed();
  };

  // 명시적으로 끈 플러그인을 치운다. 옛 판이 놓아 설치 목록에 없는 것도 포함한다. 이번 실행에만 끄는 --without 은 지우지 않는다.
  // 프로젝트가 끈 것도 지우지 않는다. 홈의 설치본은 다른 프로젝트도 쓴다.
  const disabledBy = (setting) => new Set([...resolved].filter(([name, item]) => !item.enabled && setting.enabledPlugins[name] === false).map(([name]) => name));
  const turnedOff = disabledBy(loadConfig({ env, home }).config);
  if (turnedOff.size) {
    const gone = disablePlugins({ root: ROOT, home, env, plugins: turnedOff, dry });
    if (gone.removed.length || gone.moved.length || gone.edited.length) say(t("install.disabledCleanup", { files: gone.removed.length, moved: gone.moved.length, settings: gone.edited.length }));
    if (gone.movedDir) say(t("install.movedTo", { dir: gone.movedDir }));
    for (const line of [...gone.kept.map((file) => t("report.kept", { file })), ...gone.problems.map((line) => `  ${line}`)]) say(line);
  }

  const retiredPlugins = RETIRED_PLUGINS;
  const local = loadLocalPlugins({ registry, config, home, env, fetch: !dry });
  // 설정에서 뺀 로컬 플러그인은 놓았던 사본과 훅 등록을 치운다. 원본(local-plugins/)은 사용자의 것이라 두고, 설정에 있지만 읽지 못한 것도 둔다.
  const recorded = readManifest({ home, env }), recordedItems = [...recorded?.files ?? [], ...recorded?.preexisting ?? [], ...recorded?.hooks ?? []];
  const listed = new Set(config.localPlugins.map((entry) => entry.name.slice("local/".length)));
  const dropped = new Set(recordedItems.filter((item) => item.local && !listed.has(item.plugin)).map((item) => item.plugin));
  if (dropped.size) {
    const gone = removeOwned({ home, env, plugins: dropped, dry });
    say(t("install.droppedCleanup", { names: [...dropped].join(", "), files: gone.removed.length, settings: gone.edited.length }));
    for (const line of [...gone.kept.map((file) => t("report.kept", { file })), ...gone.problems.map((line) => `  ${line}`)]) say(line);
  }
  for (const name of new Set(recordedItems.map((item) => item.plugin))) if (retiredPlugins.has(name) && !listed.has(name)) console.log(t("install.retired", { name }));

  const ownership = { root: ROOT, home, env, sources: [
    ...[...registry.values()].filter((plugin) => isEnabled(plugin.name)).map((plugin) => ({ name: plugin.name, dir: path.join(ROOT, plugin.dir) })),
    ...local.plugins,
  ] };
  // 파일을 놓기 전에 찍는다. 설치한 뒤에는 우리가 놓은 것과 원래 있던 것을 가릴 수 없다.
  const foreign = snapshotForeign(ownership);
  const isOwned = common.isOwned = ownedChecker({ home, env });

  const copied = copyPlugins({ root: ROOT, home, dotHome, hosts, isEnabled, retiredPlugins, dry, force, isOwned });
  if (!copied.ok) failed();

  const placeSkill = (options) => {
    const result = installStandaloneSkill({ ...common, ...options });
    claimReplaced(foreign, result.replaced);
    step(result);
  };
  for (const plugin of local.plugins) placeSkill({ skillName: plugin.name, source: plugin.dir });
  for (const line of local.errors) console.error(t("install.localSkipped", { line }));
  if (local.errors.length && !dry) failed();

  say(t("install.copied", { written: copied.written, skipped: copied.skipped }));
  if (copied.newer) console.log(t("install.newer", { count: copied.newer }));
  for (const n of copied.notes.slice(0, 12)) console.log(`  ${n}`);
  if (copied.notes.length > 12) console.log(t("install.moreNotes", { count: copied.notes.length - 12 }));

  const codex = hosts.includes("codex") ? findCodex(env.DOTSKILLS_CODEX_BIN) : null;
  const codexDirs = hosts.includes("codex") ? codexHomes({ home, env }) : [];
  const codexExcluded = new Set([...retiredPlugins, ...disabledBy(config), ...local.plugins.map((plugin) => plugin.name)]);
  if (!codex) console.log(t("install.noCodex"));
  else {
    const runCodex = (argv, childEnv) => {
      const command = codexCommand(codex, argv);
      // maxBuffer: `codex plugin list` 는 원격 마켓플레이스까지 나열해 1MB(기본값)를 넘는다.
      const r = spawnSync(command.file, command.args, { env: childEnv, encoding: "utf8", timeout: 600000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      if (r.error) throw r.error;
      return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
    };
    // 자식에게 홈을 분명히 알린다. Codex 는 USERPROFILE 을 바꿔도 Windows 사용자 폴더를 홈으로 쓴다.
    if (!dry) fs.mkdirSync(codexDirs[0], { recursive: true });
    // 한 홈에만 켜 둔 dotskills 플러그인도 모든 홈에 맞춘다.
    const always = [...new Set([...[...resolved].filter(([, item]) => item.enabled && item.plugin.codexPlugin).map(([name]) => name), ...codexDirs.flatMap((dir) => enabledCodexPlugins(dir))])];
    for (const codexHome of codexDirs) {
      if (codexDirs.length > 1) console.log(t("install.codexHome", { dir: codexHome }));
      // 설치돼 있지 않은 마켓플레이스는 갱신 실패 경고만 내고 넘어간다.
      for (const [marketplace, names] of [["dotskills", always], ...loadLocalState({ env, home }).codexMarketplaces.map((name) => [name, []])]) {
        const sync = syncCodexPlugins({ dry, run: runCodex, env: { ...env, CODEX_HOME: codexHome }, marketplace, always: names, exclude: codexExcluded });
        if (dry) for (const s of sync.steps.filter(s => s.startsWith("(예정)"))) console.log(`${t("report.planned")}codex ${s.replace("(예정) ", "")}`);
        else console.log(t("install.codexSynced", { marketplace, names: sync.added.join(", ") || t("install.none") }));
        for (const w of sync.warnings) console.warn(t("install.warning", { line: w }));
      }
    }
  }

  if (!installEngine({ root: ROOT, home: dotHome, env, dry, force })) failed();

  if (isEnabled("gortex")) step(installGortex({ ...common, dotHome, skipDownload: flags.has("--skip-gortex-download") }));
  const createdConfigs = [];
  if (!dry && hosts.includes("opencode") && missing.includes(openCodeConfig)) {
    fs.mkdirSync(path.dirname(openCodeConfig), { recursive: true });
    fs.writeFileSync(openCodeConfig, "{}\n", { flag: "wx" });
    createdConfigs.push(openCodeConfig);
  }
  const finishOpenCode = hosts.includes("opencode") ? stageOpenCode({ configs, file: openCodeConfig, dry }) : null;
  step(installTierGuardHooks({ ...common, plugins: ["jev", "verify-harness", "blind-audit"].filter(isEnabled) }));
  if (isEnabled("maintenance")) step(installPushCleanupHooks(common));
  const contextHooks = isEnabled("context-mode") ? installContextModeHooks(common) : null;
  if (contextHooks) step(contextHooks);
  for (const name of ["task-observer", "humanizer-ko", "visual-briefing", "daily-simplify", "impeccable"]) if (isEnabled(name)) placeSkill({ skillName: name, shared: SHARED_SKILLS.has(name) });
  if (isEnabled("verify-harness") && hosts.includes("opencode")) {
    placeSkill({ skillName: "verify-harness", source: path.join(ROOT, "plugins", "verify-harness"), hosts: ["opencode"] });
  }
  if (isEnabled("master-prompt")) {
    const prompt = installMasterPrompt({ ...common, journal, pruneProjectRules: flags.has("--prune-project-rules") });
    step(prompt);
    for (const item of prompt.tier1) if (item.written && item.created) createdConfigs.push(item.file);
  }

  // 결정 훅과 로컬 플러그인의 훅. 옛 사본의 결정 훅을 먼저 멈춰, 두 벌이 함께 도는 순간이 없게 한다.
  if (isEnabled("decision-memory")) step(retireLegacyDecisionHooks(common));
  const recordedHooks = readManifest({ home, env })?.hooks;
  const pluginHooks = installPluginHooks({ ...common, recorded: recordedHooks, sessionStart: ["decision-memory", ...SESSION_PLUGINS].some(isEnabled), plugins: [
    ...(isEnabled("decision-memory") ? [{ name: "decision-memory", dir: path.join(ROOT, "plugins", "decision-memory") }] : []),
    ...(isEnabled("verify-harness") && hosts.includes("opencode") ? [{ name: "verify-harness", dir: path.join(ROOT, "plugins", "verify-harness"), local: true, openCodeOnly: true }] : []),
    ...local.plugins,
  ] });
  step(pluginHooks);
  finishOpenCode?.();
  const committed = configs.commit();
  step(committed);
  createdConfigs.push(...committed.written.filter(file => missing.includes(file) && file !== openCodeConfig));
  if (!dry) writeHookRecords(writtenRecords(pluginHooks.records, recordedHooks, committed.failed), { home, env });

  // 공유 훅 파일이 maintenance 의 것이라, 그것을 불러오는 개인 정리 훅도 함께 켜고 끈다.
  const secreview = isEnabled("maintenance") ? await privateModule("secreview-cleanup-install.mjs") : null;
  if (secreview) step(secreview.installSecreviewCleanupHooks(common));
  const openCode = hosts.includes("opencode") ? await privateModule("opencode-models-sync.mjs") : null;
  if (openCode) {
    step(await openCode.installOpenWebuiSyncPlugin(common));
    for (const line of (await openCode.syncOpenCodeProviderModels(common)).notes) say(line);
  }

  // 훅 등록이 모두 끝난 뒤에 신뢰한다. 신뢰는 hooks.json 안의 순서까지 보므로 먼저 하면 이번에 더한 훅이 빠진다.
  if (codex) {
    for (const codexHome of codexDirs) {
      const trustArgs = [path.join(ROOT, "scripts", "codex-trust.mjs"), "--codex-bin", codex, ...[...codexExcluded].flatMap((name) => ["--exclude-plugin", `${name}@dotskills`]), ...[...pluginHooks.codexCommands, ...contextHooks?.codexCommands ?? []].flatMap((command) => ["--trust-command", command]), ...(dry ? ["--dry-run"] : [])];
      const result = spawnSync(process.execPath, trustArgs, { env: { ...env, CODEX_HOME: codexHome }, encoding: "utf8", windowsHide: true });
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error || result.status !== 0) console.warn(t("install.trustFailed", { dir: codexHome }));
    }
    console.log(t("install.trustOthers"));
  }

  if (isEnabled("maintenance")) {
    const protect = syncTmpcleanProtect({ root: ROOT, dotHome, dry });
    if (protect.file) say(t("install.protect", { added: protect.added, total: protect.total, file: protect.file }));
    for (const line of protect.warnings) console.log(t("install.notice", { line }));
  }

  if (isEnabled("jev") && !dry) {
    const missing = missingRequirements(registry.get("jev"), { home, env });
    if (missing.length) console.log(t("install.modelsSkipped", { reasons: missing.join("; ") }));
    else {
      const refresh = spawnSync(process.execPath, [path.join(ROOT, "plugins", "jev", "scripts", "jev.mjs"), "refresh-models"], { env: { ...env, DOTSKILLS_HOME: dotHome }, encoding: "utf8", timeout: 20000, windowsHide: true });
      if (refresh.status === 0) console.log(t("install.modelsDone"));
      else console.warn(t("install.modelsFailed", { reason: (refresh.stderr || "").trim().split("\n")[0] }));
    }
  }

  if (!dry) {
    writeManifest({ ...collectOwned({ ...ownership, foreign }), createdConfigs }, { home, env });
    if (foreign.size) console.log(t("install.foreign", { count: foreign.size }));
    if (copied.written) console.log(t("install.nextSession"));
  }
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT) process.exitCode = await install(process.argv.slice(2));
