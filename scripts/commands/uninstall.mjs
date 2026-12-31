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

export const uninstall = withJsHooks((args) => {
  const { has } = parse(args, ["--dry-run", "--purge-data"]);
  const dry = has("--dry-run"), refusal = has("--purge-data") ? purgeRefusal() : null;
  if (refusal) throw new Error(`데이터를 지우지 않습니다: ${refusal} (${dotHome})`);
  const result = removeOwned({ env, home, dry });
  report(result, dry);
  if (result.problems.length) return 1;
  if (!has("--purge-data")) console.log(`남겨 둠: ${dotHome} 의 결정 기록·업무일지·설정 (함께 지우려면 --purge-data)`);
  else if (dry) console.log(`[예정] 데이터 폴더를 지움: ${dotHome}`);
  else {
    fs.rmSync(dotHome, { recursive: true, force: true });
    console.log(`데이터 폴더를 지웠습니다: ${dotHome}`);
  }
  return 0;
}, { again: false });
