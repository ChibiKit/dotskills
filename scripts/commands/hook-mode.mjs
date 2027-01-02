/** hook-mode — 결정 훅을 js 와 rust 가운데 어느 쪽이 처리할지 보이고 바꾼다. */
import { t } from "../lib/cli-i18n.mjs";
import { HOOK_ENGINES, savedEngine, setHookEngine } from "../lib/hooks/mode.mjs";
import { env, home, parse, UsageError } from "./context.mjs";

export function hookMode(args) {
  if (!args.length) {
    const forced = env.DOTSKILLS_HOOK_ENGINE;
    console.log(`${forced || savedEngine({ env, home })}${forced ? t("hookMode.forced") : ""}`);
    return 0;
  }
  const { names: [mode] } = parse(args, [], 1);
  if (!HOOK_ENGINES.includes(mode)) throw new UsageError(t("hookMode.choose", { mode }));
  const { changed, problems } = setHookEngine(mode, { env, home });
  console.log(t("hookMode.changed", { mode, count: changed.reduce((sum, { count }) => sum + count, 0) }));
  for (const { file, count } of changed) console.log(t("hookMode.file", { count, file }));
  for (const line of problems) console.error(t("report.problem", { line }));
  return problems.length ? 1 : 0;
}

/** 등록을 빼는 명령은 JS 로 부르는 등록만 안다. 여기서 모드가 바뀌므로 부르는 쪽은 인자를 먼저 확인한다. 엔진으로 돌리는 중이면 되돌려 놓고 부른 뒤 again 이면 다시 바꾼다. */
export const withJsHooks = (run, { again = true } = {}) => (args) => {
  if (args.includes("--dry-run") || savedEngine({ env, home }) !== "rust") return run(args);
  const { problems } = setHookEngine("js", { env, home });
  if (problems.length) throw new Error(t("hookMode.stuck", { problems: problems.join("; ") }));
  const code = run(args);
  if (again) try { setHookEngine("rust", { env, home }); } catch (error) { console.error(t("hookMode.staysJs", { reason: error.message })); }
  return code;
};

/** scripts/commands/uninstall.mjs 가 받는 옵션과 같아야 한다. tests/cli-help.test.mjs 가 견준다. */
export const UNINSTALL_FLAGS = ["--dry-run", "--purge-data"];

/** uninstall 은 모드를 되돌린 뒤에 인자를 읽는다. 잘못 적은 명령이 모드를 바꾸지 않게 여기서 먼저 확인한다. */
export async function uninstall(args) {
  parse(args, UNINSTALL_FLAGS);
  return (await import("./uninstall.mjs")).uninstall(args);
}
