/** plugins — enable 과 disable. 켬·끔을 설정에 적고, 끌 때는 놓은 파일과 등록을 치운다. */
import { readUserConfig, saveHomePlugin, saveUserConfig } from "../dotskills-config.mjs";
import { t } from "../lib/cli-i18n.mjs";
import { disablePlugins, otherHomes, restoreRegistrations } from "../lib/ownership.mjs";
import { loadRegistry, missingRequirements } from "../lib/registry.mjs";
import { env, home, parse, report, ROOT, UsageError } from "./context.mjs";
import { withJsHooks } from "./hook-mode.mjs";

function setPlugin(name, on, registry) {
  // config.json 은 이 데이터 폴더를 쓰는 모든 홈에 적용된다. 다른 홈이 함께 쓰면 이 홈의 것만 따로 적는다.
  const others = otherHomes({ env, home });
  let saved;
  if (others.length) saved = t("plugins.thisHome", { file: saveHomePlugin(name, on, { env, home }) });
  else {
    const config = readUserConfig({ env, home });
    config.enabledPlugins = { ...config.enabledPlugins, [name]: on };
    saved = saveUserConfig(config, { env, home });
    saveHomePlugin(name, null, { env, home });
  }
  console.log(t(on ? "plugins.on" : "plugins.off", { name, saved }));
  if (on) {
    for (const file of restoreRegistrations(name, { env, home })) console.log(t("plugins.restored", { file }));
    for (const line of missingRequirements(registry.get(name), { env, home })) console.log(t("plugins.stillNeeds", { line }));
    if (registry.get(name).network?.length) console.log(t("plugins.network", { hosts: registry.get(name).network.join(", ") }));
    console.log(t("plugins.apply"));
    return 0;
  }
  const result = disablePlugins({ root: ROOT, env, home, plugins: new Set([name]) });
  report(result, false);
  return result.problems.length ? 1 : 0;
}

/** 이름을 확인한 다음에야 훅 모드를 건드린다. */
const command = (on) => (args) => {
  const { names: [name] } = parse(args, [], 1), registry = loadRegistry(ROOT);
  if (!registry.has(name)) throw new UsageError(t("plugins.unknown", { name, names: [...registry.keys()].join(", ") }));
  return withJsHooks(() => setPlugin(name, on, registry))(args);
};

export const enable = command(true);
export const disable = command(false);
