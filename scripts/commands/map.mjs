/** map — 모듈 지도. 색인과 검색은 엔진이, 지도와 디스크의 대조는 modular-build 의 스크립트가 한다. */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { t } from "../lib/cli-i18n.mjs";
import { ROOT, UsageError, wordsOf } from "./context.mjs";
import { runEngine } from "./engine.mjs";

const ACTIONS = ["index", "query", "check"];

export function map(args) {
  const [action, ...rest] = args;
  if (!ACTIONS.includes(action)) throw new UsageError(t("args.action", { command: "map", actions: ACTIONS.join(", ") }));
  if (action !== "check") return runEngine("map", args);
  // module-map.mjs 는 모르는 옵션을 조용히 지나친다. 잘못 적은 --strict 가 통과로 보이지 않게 먼저 거른다.
  const words = wordsOf(rest, { switches: ["--recursive", "--strict"], values: ["--root"] });
  if (words.length) throw new UsageError(t("args.unknownArgument", { names: words.join(" ") }));
  const checked = spawnSync(process.execPath, [path.join(ROOT, "plugins", "modular-build", "scripts", "module-map.mjs"), ...args], { stdio: "inherit", windowsHide: true });
  if (checked.error) throw checked.error;
  return checked.status ?? 1;
}
