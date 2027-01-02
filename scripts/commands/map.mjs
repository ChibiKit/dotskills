/** map — 모듈 지도. 색인과 검색은 엔진이, 지도와 디스크의 대조는 modular-build 의 스크립트가 한다. */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { t } from "../lib/cli-i18n.mjs";
import { optionsOnly, ROOT, UsageError, wordsOf } from "./context.mjs";
import { runEngine } from "./engine.mjs";

/** 동작마다 받는 옵션. 엔진이 없어도 잘못 적은 것을 먼저 알린다. index·query 는 engine/src/map/mod.rs 와 같아야 한다. tests/cli-help.test.mjs 가 견준다. */
export const MAP = {
  index: { values: ["--root", "--db"] },
  query: { switches: ["--json", "--with-guide"], values: ["--root", "--db", "--limit"] },
  check: { switches: ["--recursive", "--strict"], values: ["--root"] },
};

export function map(args) {
  const [action, ...rest] = args;
  if (!Object.hasOwn(MAP, action)) throw new UsageError(t("args.action", { command: "map", actions: Object.keys(MAP).join(", ") }));
  // module-map.mjs 는 모르는 옵션을 조용히 지나친다. 잘못 적은 --strict 가 통과로 보이지 않게 먼저 거른다.
  (action === "query" ? wordsOf : optionsOnly)(rest, MAP[action]);
  if (action !== "check") return runEngine("map", args);
  const checked = spawnSync(process.execPath, [path.join(ROOT, "plugins", "modular-build", "scripts", "module-map.mjs"), ...args], { stdio: "inherit", windowsHide: true });
  if (checked.error) throw checked.error;
  return checked.status ?? 1;
}
