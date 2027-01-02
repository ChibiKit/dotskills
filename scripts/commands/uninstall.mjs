/** uninstall — 설치기가 놓은 파일과 등록만 지운다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { t } from "../lib/cli-i18n.mjs";
import { otherHomes, readManifest, removeOwned } from "../lib/ownership.mjs";
import { dotHome, env, home, parse, report } from "./context.mjs";
import { withJsHooks } from "./hook-mode.mjs";

/** 지워도 되는 데이터 폴더인지. 잘못 가리킨 DOTSKILLS_HOME 이 홈이나 저장소를 지우게 두지 않는다. */
function purgeRefusal() {
  if (!readManifest({ env, home })) return t("uninstall.noManifest");
  const others = otherHomes({ env, home });
  if (others.length) return t("uninstall.shared", { homes: others.join(", ") });
  const target = fs.realpathSync(dotHome);
  if (path.dirname(target) === target || [home, os.tmpdir(), process.cwd()].some((dir) => { const rel = path.relative(target, fs.realpathSync(dir)); return !rel.startsWith("..") && !path.isAbsolute(rel); })) return t("uninstall.holdsFolders");
  if (fs.existsSync(path.join(target, ".git"))) return t("uninstall.isRepository");
  return null;
}

/** dir 이 링크가 아니고, 실제로도 데이터 폴더 안의 바로 그 자리에 있는 폴더인지. 링크 너머는 사용자의 폴더다. */
function isOwnFolder(dir) {
  if (!fs.lstatSync(dir).isDirectory()) return false; // 심볼릭 링크와 윈도우 정션은 폴더로 나오지 않는다
  const expected = path.join(fs.realpathSync.native(dotHome), path.relative(dotHome, dir));
  return path.relative(expected, fs.realpathSync.native(dir)) === "";
}

/**
 * 설치할 때 엔진을 빌드한 자리(build/engine, 수백 MB)를 지운다. 다시 만들 수 있는 캐시라 묻지 않는다.
 * build 나 build/engine 이 링크면 그 너머는 우리 것이 아니므로 그대로 둔다. 캐시 안의 링크는 fs.rmSync 가 링크만 지운다.
 * DOTSKILLS_HOME 이 다른 폴더를 가리킬 수 있으므로 build 는 비었을 때만 지운다.
 * @returns {boolean} 지울 것이 없거나 지웠으면 true
 */
function removeBuildCache(dry) {
  const build = path.join(dotHome, "build"), cache = path.join(build, "engine");
  if (!fs.existsSync(cache) || otherHomes({ env, home }).length) return true;
  try {
    const linked = [build, cache].find((dir) => !isOwnFolder(dir));
    if (linked) {
      console.log(t("uninstall.cacheLinked", { dir: linked }));
      return true;
    }
    console.log(`${dry ? t("report.planned") : ""}${t("uninstall.cacheRemoved", { dir: cache })}`);
    if (dry) return true;
    fs.rmSync(cache, { recursive: true, force: true, maxRetries: 3 });
    if (!fs.readdirSync(build).length) fs.rmdirSync(build);
    return true;
  } catch (error) {
    console.error(t("report.problem", { line: `${cache}: ${error.message}` }));
    return false;
  }
}

export const uninstall = withJsHooks((args) => {
  const { has } = parse(args, ["--dry-run", "--purge-data"]);
  const dry = has("--dry-run"), refusal = has("--purge-data") ? purgeRefusal() : null;
  if (refusal) throw new Error(t("uninstall.refused", { reason: refusal, dir: dotHome }));
  const result = removeOwned({ env, home, dry });
  report(result, dry);
  if (result.problems.length || !removeBuildCache(dry)) return 1;
  if (!has("--purge-data")) console.log(t("uninstall.kept", { dir: dotHome }));
  else if (dry) console.log(`${t("report.planned")}${t("uninstall.purged", { dir: dotHome })}`);
  else {
    fs.rmSync(dotHome, { recursive: true, force: true });
    console.log(t("uninstall.purged", { dir: dotHome }));
  }
  return 0;
}, { again: false });
