/** uninstall — 설치기가 놓은 파일과 등록만 지운다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { otherHomes, readManifest, removeOwned } from "../lib/ownership.mjs";
import { dotHome, env, home, parse, report } from "./context.mjs";
import { withJsHooks } from "./hook-mode.mjs";

/** 지워도 되는 데이터 폴더인지. 잘못 가리킨 DOTSKILLS_HOME 이 홈이나 저장소를 지우게 두지 않는다. */
function purgeRefusal() {
  if (!readManifest({ env, home })) return "설치 목록이 없어 이 폴더가 dotskills 의 것인지 확인할 수 없습니다";
  const others = otherHomes({ env, home });
  if (others.length) return `다른 홈의 설치본도 이 폴더를 씁니다: ${others.join(", ")}`;
  const target = fs.realpathSync(dotHome);
  if (path.dirname(target) === target || [home, os.tmpdir(), process.cwd()].some((dir) => { const rel = path.relative(target, fs.realpathSync(dir)); return !rel.startsWith("..") && !path.isAbsolute(rel); })) return "홈·임시 폴더·작업 폴더를 품고 있습니다";
  if (fs.existsSync(path.join(target, ".git"))) return "git 저장소입니다";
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
      console.log(`엔진 빌드 캐시가 링크라 지우지 않습니다: ${linked}`);
      return true;
    }
    console.log(`${dry ? "[예정] " : ""}엔진 빌드 캐시를 지움: ${cache}`);
    if (dry) return true;
    fs.rmSync(cache, { recursive: true, force: true, maxRetries: 3 });
    if (!fs.readdirSync(build).length) fs.rmdirSync(build);
    return true;
  } catch (error) {
    console.error(`  문제: ${cache}: ${error.message}`);
    return false;
  }
}

export const uninstall = withJsHooks((args) => {
  const { has } = parse(args, ["--dry-run", "--purge-data"]);
  const dry = has("--dry-run"), refusal = has("--purge-data") ? purgeRefusal() : null;
  if (refusal) throw new Error(`데이터를 지우지 않습니다: ${refusal} (${dotHome})`);
  const result = removeOwned({ env, home, dry });
  report(result, dry);
  if (result.problems.length || !removeBuildCache(dry)) return 1;
  if (!has("--purge-data")) console.log(`남겨 둠: ${dotHome} 의 결정 기록·업무일지·설정 (함께 지우려면 --purge-data)`);
  else if (dry) console.log(`[예정] 데이터 폴더를 지움: ${dotHome}`);
  else {
    fs.rmSync(dotHome, { recursive: true, force: true });
    console.log(`데이터 폴더를 지웠습니다: ${dotHome}`);
  }
  return 0;
}, { again: false });
