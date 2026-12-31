/** hook-mode — 결정 훅을 js 와 rust 가운데 어느 쪽이 처리할지 보이고 바꾼다. */
import { HOOK_ENGINES, savedEngine, setHookEngine } from "../lib/hooks/mode.mjs";
import { env, home, parse, UsageError } from "./context.mjs";

export function hookMode(args) {
  if (!args.length) {
    const forced = env.DOTSKILLS_HOOK_ENGINE;
    console.log(`${forced || savedEngine({ env, home })}${forced ? " (환경변수 DOTSKILLS_HOOK_ENGINE)" : ""}`);
    return 0;
  }
  const { names: [mode] } = parse(args, [], 1);
  if (!HOOK_ENGINES.includes(mode)) throw new UsageError(`js 나 rust 를 적어 주십시오: ${mode}`);
  const { changed, problems } = setHookEngine(mode, { env, home });
  console.log(`결정 훅: ${mode} (등록 ${changed.reduce((sum, { count }) => sum + count, 0)}개를 바꿈)`);
  for (const { file, count } of changed) console.log(`  ${count}개: ${file}`);
  for (const line of problems) console.error(`  문제: ${line}`);
  return problems.length ? 1 : 0;
}

/** 등록을 빼는 명령은 JS 로 부르는 등록만 안다. 엔진으로 돌리는 중이면 되돌려 놓고 부른 뒤 again 이면 다시 바꾼다. */
export const withJsHooks = (run, { again = true } = {}) => (args) => {
  if (args.includes("--dry-run") || savedEngine({ env, home }) !== "rust") return run(args);
  const { problems } = setHookEngine("js", { env, home });
  if (problems.length) throw new Error(`훅 등록을 JS 로 되돌리지 못해 멈췄습니다: ${problems.join("; ")}`);
  const code = run(args);
  if (again) try { setHookEngine("rust", { env, home }); } catch (error) { console.error(`결정 훅은 JS 로 둡니다: ${error.message}`); }
  return code;
};
