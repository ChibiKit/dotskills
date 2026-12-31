/** context — 명령들이 함께 쓰는 홈·저장소 위치, 인자 검사, 결과 출력. */
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dotskillsHome } from "../dotskills-config.mjs";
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
  if (unknown) throw new UsageError(`알 수 없는 옵션: ${unknown}`);
  if (names.length !== positional) throw new UsageError(positional ? "이름 하나를 적어 주십시오" : `알 수 없는 인자: ${names.join(" ")}`);
  return { names, has: (flag) => used.includes(flag) };
}

export function report(result, dry) {
  console.log(`${dry ? "[예정] " : ""}지움: 파일 ${result.removed.length}개 · 등록을 뺀 설정 ${result.edited.length}곳`);
  for (const file of result.edited) console.log(`  설정: ${file}`);
  for (const file of result.kept) console.log(`  고친 파일이라 남김: ${file}`);
  if (result.movedDir) console.log(`  설치 전부터 있던 플러그인 파일 ${result.moved.length}개를 옮김: ${result.movedDir}`);
  if (result.backupDir) console.log(`  고치기 전 설정 사본: ${result.backupDir}`);
  for (const line of result.problems) console.error(`  문제: ${line}`);
}
