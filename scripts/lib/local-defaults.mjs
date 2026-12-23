/**
 * local-defaults — 이 저장소의 overlay/local-defaults.json 을 이 PC 의 state/local.json 에 심는다. 이미 있는 값은 바꾸지 않는다.
 * 옛 판이 코드에 갖고 있던 보호 이름 규칙이 여기로 옮겨 왔다. 새 엔진은 이 파일에서만 읽으므로 install 과 migrate 가 모두 먼저 심는다.
 * 공개판에는 overlay 가 없고 옮겨 올 규칙도 없으므로 아무것도 하지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { dotskillsHome, writeJsonAtomic } from "../dotskills-config.mjs";

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

/** 심을 내용. 심을 것이 없으면 null. */
export function localStateSeed({ root, env, home }) {
  const file = path.join(dotskillsHome({ env, home }), "state", "local.json"), source = path.join(root, "overlay", "local-defaults.json");
  if (!fs.existsSync(source)) return null;
  const defaults = readJson(source);
  // 손상된 파일은 덮어쓰지 않고 멈춘다. 정리기가 보호를 잃은 채 돌면 안 된다.
  const current = fs.existsSync(file) ? readJson(file) : {};
  const added = Object.keys(defaults).filter((name) => !Object.hasOwn(current, name));
  return added.length ? { file, added, value: { ...defaults, ...current } } : null;
}

export function seedLocalState(options) {
  const seed = localStateSeed(options);
  if (seed) writeJsonAtomic(seed.file, seed.value);
}
