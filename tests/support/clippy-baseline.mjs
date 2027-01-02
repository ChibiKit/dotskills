// Clippy 를 돌려, 아래에 적은 자리의 경고만 넘기고 나머지 경고는 모두 실패로 본다. CI 가 쓴다.
// 규칙을 통째로 끄면(-A) 새로 생긴 같은 경고도 지나가므로, 규칙·파일·코드가 모두 같은 것 하나씩만 봐준다.
//   node tests/support/clippy-baseline.mjs
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** v2.0.2 의 lib 에 이미 있던 경고. code 는 경고가 가리키는 첫 줄이다. 고치면 그 줄을 지운다. */
export const BASELINE = [
  { lint: "clippy::large_enum_variant", file: "src/hook/mod.rs", code: "pub enum Plan {" },
  { lint: "clippy::option_map_unit_fn", file: "src/hub/import_linear.rs", code: "row.as_object_mut().map(|fields| {" },
  { lint: "clippy::type_complexity", file: "src/hub/request.rs", code: "pub fn json_with_base<T: DeserializeOwned>(&self) -> ApiResult<(T, Option<(i64, Option<SeenNodes>)>)> {" },
];

/** cargo 의 JSON 출력에서 경고와 오류를 모은다. lib 과 lib 시험이 같은 자리를 두 번 알리면 하나로 센다. */
export function diagnostics(output) {
  const found = new Map();
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;
    const { reason, message } = JSON.parse(line);
    if (reason !== "compiler-message" || !/^(?:warning|error)/.test(message.level)) continue;
    const at = message.spans.find((span) => span.is_primary);
    // "3 warnings emitted" 같은 마무리 글에는 규칙도 자리도 없다.
    if (!at && !message.code && /^(?:\d+ warnings? emitted|aborting due to)/.test(message.message)) continue;
    const item = { lint: message.code?.code ?? message.level, file: at?.file_name.replaceAll("\\", "/") ?? "", line: at?.line_start ?? 0, code: at?.text[0]?.text.trim() ?? "", rendered: message.rendered ?? message.message };
    found.set(JSON.stringify([item.lint, item.file, item.line, at?.column_start, at ? "" : message.message]), item);
  }
  return [...found.values()];
}

/** 봐주기로 한 것을 하나씩 지우고 남은 경고(unexpected)와, 이제 나오지 않는 것(stale). */
export function compare(items, baseline = BASELINE) {
  const left = [...baseline], unexpected = items.filter((item) => {
    const at = left.findIndex((known) => ["lint", "file", "code"].every((key) => known[key] === item[key]));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  return { unexpected, stale: left };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const { status, stdout, error } = spawnSync("cargo", ["clippy", "--manifest-path", "engine/Cargo.toml", "--locked", "--all-targets", "--message-format=json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (error) throw error;
  const { unexpected, stale } = compare(diagnostics(stdout));
  for (const { rendered } of unexpected) console.error(rendered);
  for (const { lint, file } of stale) console.log(`이제 나오지 않는 경고입니다. BASELINE 에서 지우십시오: ${lint} ${file}`);
  console.log(`clippy: 새 경고 ${unexpected.length}개, 봐준 경고 ${BASELINE.length - stale.length}개`);
  process.exitCode = status || (unexpected.length ? 1 : 0);
}
