/** context — 명령들이 함께 쓰는 홈·저장소 위치, 인자 검사, 결과 출력. */
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { dotskillsHome } from "../dotskills-config.mjs";
import { t } from "../lib/cli-i18n.mjs";
import { confineHostEnv } from "../lib/hostless-env.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
confineHostEnv();
export const env = process.env, home = os.homedir(), dotHome = dotskillsHome({ env, home });
export const engineFile = path.join(dotHome, "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");

/** 잘못 쓴 명령. cli.mjs 가 사용법과 함께 알리고 종료 코드 2 를 낸다. */
export class UsageError extends Error { name = "UsageError"; }

/** 허용한 플래그와 위치 인자 개수만 받는다. */
export function parse(args, flags, positional = 0) {
  const names = args.filter((arg) => !arg.startsWith("--")), used = args.filter((arg) => arg.startsWith("--"));
  const unknown = used.find((flag) => !flags.includes(flag));
  if (unknown) throw new UsageError(t("args.unknownOption", { option: unknown }));
  if (names.length !== positional) throw new UsageError(positional ? t("args.oneName") : t("args.unknownArgument", { names: names.join(" ") }));
  return { names, has: (flag) => used.includes(flag) };
}

/** 옵션이 모두 아는 것이고 값이 있는지 보고, 옵션과 값을 뺀 낱말을 돌려준다. 다른 프로그램에 그대로 넘길 인자를 먼저 거를 때 쓴다. -x 꼴도 모르는 옵션으로 보며, 낱말이 자유로운 검색어인 명령만 freeText 로 받아들인다. */
export function wordsOf(args, { switches = [], values = [], freeText = false }) {
  const words = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (!arg.startsWith("-") || (freeText && !arg.startsWith("--"))) words.push(arg);
    else if (values.includes(arg)) { if (!args[++at] || args[at].startsWith("--")) throw new UsageError(t("args.needsValue", { option: arg })); }
    else if (!switches.includes(arg)) throw new UsageError(t("args.unknownOption", { option: arg }));
  }
  return words;
}

/** 낱말을 받지 않는 명령의 인자. 옵션이 아닌 것이 하나라도 있으면 거절한다. */
export function optionsOnly(args, spec) {
  const words = wordsOf(args, spec);
  if (words.length) throw new UsageError(t("args.unknownArgument", { names: words.join(" ") }));
}

/** node:util 의 parseArgs 를 부르고, 잘못 쓴 것은 UsageError 로 알린다. */
export function parseOptions(config) {
  try { return parseArgs(config); } catch (error) {
    const option = error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && /'([^']+)'/.exec(error.message)?.[1];
    throw new UsageError(option ? t("args.unknownOption", { option }) : error.message);
  }
}

export function report(result, dry) {
  console.log(`${dry ? t("report.planned") : ""}${t("report.removed", { files: result.removed.length, settings: result.edited.length })}`);
  for (const file of result.edited) console.log(t("report.setting", { file }));
  for (const file of result.kept) console.log(t("report.kept", { file }));
  if (result.movedDir) console.log(t("report.moved", { count: result.moved.length, dir: result.movedDir }));
  if (result.backupDir) console.log(t("report.backup", { dir: result.backupDir }));
  for (const line of result.problems) console.error(t("report.problem", { line }));
}
