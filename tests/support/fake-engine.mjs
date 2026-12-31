import { execFileSync } from "node:child_process";
import path from "node:path";

const cargo = path.resolve(import.meta.dirname, "../fake-cargo.cjs");

export function fakeEngineEnv() {
  // 물려받은 CARGO_TARGET_DIR 을 함께 쓰면 동시에 도는 시험이 서로의 산출물을 지운다. undefined 인 칸은 자식에게 넘어가지 않는다.
  const env = { DOTSKILLS_CARGO: cargo, CARGO_TARGET_DIR: undefined };
  if (process.platform === "win32") {
    env.NODE_OPTIONS = [process.env.NODE_OPTIONS, "--import=" + import.meta.url].filter(Boolean).join(" ");
  }
  return env;
}

export function verifyFakeEngine(file, root, env) {
  execFileSync(process.execPath, [env.DOTSKILLS_CARGO, "--verify", file], { cwd: root, env });
}

// Installs run in install.mjs or inside the CLI. Only emulate the staged fixture's version probe.
if (["install.mjs", "cli.mjs"].some((name) => process.argv[1] === path.resolve(import.meta.dirname, "../../scripts", name))
    && process.env.DOTSKILLS_CARGO === cargo) {
  const { default: child } = await import("node:child_process");
  const { syncBuiltinESMExports } = await import("node:module");
  const { spawnSync } = child;
  child.spawnSync = (file, args, options) =>
    /^dotskills\.exe\.new\.\d+$/.test(path.basename(file)) && args?.[0] === "--version"
      ? spawnSync(process.execPath, [process.env.DOTSKILLS_CARGO, "--verify", file], options)
      : spawnSync(file, args, options);
  syncBuiltinESMExports();
}
