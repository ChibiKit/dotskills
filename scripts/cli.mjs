#!/usr/bin/env node
/** cli — dotskills 명령의 입구. 명령마다 commands/ 의 모듈 하나를 그때 불러온다. 여기에는 정적 import 를 두지 않아 --help 와 가벼운 명령이 설치기를 읽지 않는다. */
const DOCTOR = "doctor     [--json] [--discover | --instructions]";
const INSTRUCTIONS = `instructions  [--dry-run] [--only R1,R2]   전역 지시 파일의 정리를 미리 본다
             --apply --only R1,R2 --plan HASH | --restore ID`;
const USAGE = `dotskills <command>

  install    [--with a,b] [--without c] [--host claude] [--dry-run]
  map        index | query <keywords...> [--root DIR] [--db FILE] [--with-guide]
             check [--recursive] [--strict] [--root DIR]
  worker     config --host HOST --profile full|isolated|minimal [--server NAME] [--skill PATH] [--guards FILE]
  hub        init | next | pregate | recall | serve | spec | issue | claim | stamp | artifact | brief | checkpoint | event | import-linear [--root DIR]
             serve [--port N] [--no-open]   이 PC 에서만 열리는 웹 화면을 띄운다
             상세 옵션은 dotskills hub --help 참조
  context, tmp-clean  네이티브 엔진 전용 (각 명령의 --help 참조)
  guide      init | check [--root DIR]
  eval-gate  [--base REF] [--head REF] [--dry-run] [--json]
  test-affected  [--base REF] [--head REF] [--root DIR] [--explain] [--json]
             고를 시험만 보여 준다. 확신할 수 없으면 전체를 고른다
  enable     <plugin>
  disable    <plugin>
  ${DOCTOR}
  ${INSTRUCTIONS}
  uninstall  [--dry-run] [--purge-data]
  migrate    [--dry-run | --apply | --rollback <id>] [--json]
  hook-mode  [js | rust]   js 는 결정 훅을 곧바로 JS 다리로 되돌린다
  --version`;

const COMMANDS = {
  install: async () => (await import("./install.mjs")).install,
  map: async () => (await import("./commands/map.mjs")).map,
  worker: async () => (await import("./commands/worker.mjs")).worker,
  hub: async () => (await import("./commands/engine.mjs")).hub,
  guide: async () => (await import("./commands/guide.mjs")).guide,
  "eval-gate": async () => (await import("./eval-gate.mjs")).evalGate,
  "test-affected": async () => (await import("./commands/test-affected.mjs")).testAffected,
  enable: async () => (await import("./commands/plugins.mjs")).enable,
  disable: async () => (await import("./commands/plugins.mjs")).disable,
  doctor: async () => (await import("./commands/doctor.mjs")).doctor,
  instructions: async () => (await import("./commands/instructions.mjs")).instructions,
  uninstall: async () => (await import("./commands/uninstall.mjs")).uninstall,
  migrate: async () => (await import("./commands/migrate.mjs")).migrate,
  "hook-mode": async () => (await import("./commands/hook-mode.mjs")).hookMode,
};

const [command, ...rest] = process.argv.slice(2);
if (!command || ["--help", "-h", "help"].includes(command)) console.log(USAGE);
else if (command === "--version") {
  const { readFileSync } = await import("node:fs");
  console.log(`dotskills ${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}`);
} else if (["doctor", "instructions"].includes(command) && rest.length === 1 && ["--help", "-h"].includes(rest[0])) {
  console.log("dotskills " + (command === "doctor" ? DOCTOR : INSTRUCTIONS));
} else if (!Object.hasOwn(COMMANDS, command)) {
  console.error(`알 수 없는 명령: ${command}\n\n${USAGE}`);
  process.exitCode = 2;
} else {
  try { process.exitCode = await (await COMMANDS[command]())(rest); } catch (error) {
    const misused = error.name === "UsageError";
    console.error(error.message);
    if (misused) console.error(`\n${USAGE}`);
    process.exitCode = misused ? 2 : 1;
  }
}
