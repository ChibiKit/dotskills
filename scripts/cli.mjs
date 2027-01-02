#!/usr/bin/env node
/** cli — dotskills 명령의 입구. 명령마다 commands/ 의 모듈 하나를 그때 불러온다. 여기에는 정적 import 를 두지 않아 --help 와 가벼운 명령이 설치기를 읽지 않는다. 도움말은 여기서 먼저 처리해, 지우거나 쓰는 명령이 --help 와 함께 불려도 아무것도 하지 않는다. */
const COMMANDS = {
  install: async () => (await import("./commands/install.mjs")).install,
  map: async () => (await import("./commands/map.mjs")).map,
  worker: async () => (await import("./commands/worker.mjs")).worker,
  hub: async () => (await import("./commands/engine.mjs")).hub,
  context: async () => (await import("./commands/engine.mjs")).context,
  "tmp-clean": async () => (await import("./commands/engine.mjs")).tmpClean,
  dm: async () => (await import("./commands/dm.mjs")).dm,
  guide: async () => (await import("./commands/guide.mjs")).guide,
  "eval-gate": async () => (await import("./eval-gate.mjs")).evalGate,
  "test-affected": async () => (await import("./commands/test-affected.mjs")).testAffected,
  enable: async () => (await import("./commands/plugins.mjs")).enable,
  disable: async () => (await import("./commands/plugins.mjs")).disable,
  doctor: async () => (await import("./commands/doctor.mjs")).doctor,
  instructions: async () => (await import("./commands/instructions.mjs")).instructions,
  uninstall: async () => (await import("./commands/hook-mode.mjs")).uninstall,
  migrate: async () => (await import("./commands/migrate.mjs")).migrate,
  "hook-mode": async () => (await import("./commands/hook-mode.mjs")).hookMode,
};

const { t, wantsHelp } = await import("./lib/cli-i18n.mjs");
const [command, ...rest] = process.argv.slice(2);
if (!command || ["--help", "-h", "help"].includes(command)) console.log(t("cli.usage"));
else if (command === "--version") {
  const { readFileSync } = await import("node:fs");
  console.log(`dotskills ${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}`);
} else if (!Object.hasOwn(COMMANDS, command)) {
  console.error(`${t("cli.unknownCommand", { command })}\n\n${t("cli.usage")}`);
  process.exitCode = 2;
} else if (command !== "dm" && wantsHelp(rest)) {
  // dm 의 도움말은 따로 설치되는 dm.mjs 가 스스로 낸다.
  console.log((await import("./lib/cli-help.mjs")).helpFor(command, rest));
} else {
  try { process.exitCode = await (await COMMANDS[command]())(rest); } catch (error) {
    const misused = error.name === "UsageError";
    console.error(error.message);
    if (misused) console.error(`\n${t("cli.usage")}`);
    process.exitCode = misused ? 2 : 1;
  }
}
