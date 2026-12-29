import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { preflight, linkerFailure } from "../scripts/lib/engine-toolchain.mjs";

test("MSVC needs a real VC linker and matching SDK, never Git usr/bin/link.exe", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vc-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function touch(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  const env = { ProgramFiles: root, PATH: path.join(root, "Git/usr/bin") };
  touch(path.join(env.PATH, "link.exe"));
  const check = () => preflight({ platform: "win32", env, interactive: false, run: () => ({ stdout: "host: x86_64-pc-windows-msvc" }) });
  assert.match(check(), /MSVC link.exe.*Windows SDK/);
  const bin = path.join(root, "Microsoft Visual Studio/2022/BuildTools/VC/Tools/MSVC/14/bin/Hostx64/x64");
  touch(path.join(bin, "link.exe"));
  touch(path.join(bin, "cl.exe"));
  assert.match(check(), /winget install .*Microsoft.VisualStudio.2022.BuildTools.*Workload.VCTools --includeRecommended/);
  assert.match(check(), /https:\/\/visualstudio.microsoft.com/);
  const sdk = path.join(root, "Windows Kits/10/Lib/10.0");
  touch(path.join(sdk, "um/x64/kernel32.lib"));
  assert.ok(check());
  touch(path.join(sdk, "ucrt/x64/ucrt.lib"));
  assert.equal(check(), null);
});

test("Windows GNU skips MSVC, unattended runs never launch winget", () => {
  const run = (cmd) => {
    assert.equal(cmd, "rustc");
    return { stdout: "host: x86_64-pc-windows-gnu" };
  };
  assert.equal(preflight({ platform: "win32", env: {}, run }), null);
});

test("macOS needs selected tools and cc, Linux accepts any working compiler", () => {
  const check = (platform, tools) => preflight({ platform, run: cmd => ({ status: tools.includes(cmd) ? 0 : 1 }) });
  assert.match(check("darwin", ["cc"]), /xcode-select --install/);
  assert.ok(check("darwin", ["xcode-select"]));
  assert.equal(check("darwin", ["cc", "xcode-select"]), null);
  for (const cc of ["cc", "gcc", "clang"]) assert.equal(check("linux", [cc]), null);
  assert.match(check("linux", []), /build-essential/);
});

test("translate only linker diagnostics, including Git coreutils and SDK failures", () => {
  for (const [crate, reason] of [
    ["io-lifetimes", "linker `link.exe` not found"],
    ["proc-macro2", "link.exe: extra operand 'foo'"],
    ["libsqlite3-sys", "fatal error LNK1104: cannot open file 'kernel32.lib'"],
    ["proc-macro2", "linking with `Git/usr/bin/link.exe` failed"],
  ]) {
    const msg = linkerFailure(reason + "\ncould not compile " + crate + " (build script) exit 101", "win32");
    assert.match(msg, /Windows SDK/);
    assert.doesNotMatch(msg, /101/);
  }
  assert.equal(linkerFailure("could not compile proc-macro2 (build script) exit 101", "win32"), null);
  assert.equal(linkerFailure("linking with link.exe failed: LNK2019 unresolved external", "win32"), null);
  assert.match(linkerFailure("linker `cc` not found", "linux"), /build-essential/);
});

test("only affirmative interactive consent runs winget, then recheck the SDK", () => {
  const env = { LOCALAPPDATA: "local", SystemRoot: "system" };
  for (const [interactive, available, answer, expected] of [
    [false, true, 1, []], [true, false, 1, ["--version"]],
    [true, true, 2, ["--version", "/M"]], [true, true, 1, ["--version", "/M", "install"]],
  ]) {
    const calls = [];
    const run = (cmd, args) => {
      if (cmd === "rustc") return { stdout: "host: x86_64-pc-windows-msvc" };
      calls.push(args[0]);
      if (args[0] === "install") assert.match(args.at(-1), /--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended/);
      return { status: args[0] === "/M" ? answer : available ? 0 : 1 };
    };
    assert.match(preflight({ platform: "win32", env, run, interactive }), /Windows SDK/);
    assert.deepEqual(calls, expected);
  }
});
