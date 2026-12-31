/** plugins — enable 과 disable. 켬·끔을 설정에 적고, 끌 때는 놓은 파일과 등록을 치운다. */
import { readUserConfig, saveHomePlugin, saveUserConfig } from "../dotskills-config.mjs";
import { disablePlugins, otherHomes, restoreRegistrations } from "../lib/ownership.mjs";
import { loadRegistry, missingRequirements } from "../lib/registry.mjs";
import { env, home, parse, report, ROOT, UsageError } from "./context.mjs";
import { withJsHooks } from "./hook-mode.mjs";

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

export const enable = withJsHooks((args) => setPlugin(args, true));
export const disable = withJsHooks((args) => setPlugin(args, false));
