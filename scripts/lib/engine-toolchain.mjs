import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const workload = "--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended";
const installArgs = ["install", "--id", "Microsoft.VisualStudio.2022.BuildTools", "--exact", "--override", workload];
const help = {
  win32: [
    "MSVC link.exe 또는 Windows SDK를 찾지 못했습니다. / MSVC link.exe or the Windows SDK is missing or unavailable.",
    "Git usr/bin/link.exe는 사용할 수 없습니다. / Use the MSVC linker, not Git usr/bin/link.exe.",
    'winget ' + installArgs.slice(0, -1).join(" ") + ' "' + workload + '"',
    "https://visualstudio.microsoft.com/visual-cpp-build-tools/",
    "이미 설치했다면 Visual Studio Installer에서 C++ 데스크톱 개발과 Windows SDK를 추가하세요. / For an existing installation, add Desktop development with C++ and Windows SDK.",
    "새 터미널에서 다시 설치하세요. / Retry dotskills install in a new terminal.",
  ].join("\n"),
  darwin: "Xcode 명령줄 도구와 cc가 필요합니다. / Install Xcode Command Line Tools and cc:\nxcode-select --install",
  linux: "C 컴파일러가 필요합니다. / Install cc, gcc or clang. Debian/Ubuntu:\nsudo apt install build-essential",
};

function children(dir) {
  try { return fs.readdirSync(dir).map(name => path.join(dir, name)); }
  catch { return []; }
}

function hasMSVC(env, run, arch) {
  const roots = [...new Set([env["ProgramFiles(x86)"], env.ProgramFiles, env.ProgramW6432].filter(Boolean))];
  const vs = roots.map(root => path.join(root, "Microsoft Visual Studio"));
  const where = vs.map(dir => path.join(dir, "Installer", "vswhere.exe")).find(fs.existsSync);
  const installs = where ? (run(where, ["-products", "*", "-property", "installationPath", "-utf8"]).stdout || "").trim().split(/\r?\n/).filter(Boolean) : [];
  installs.push(...vs.flatMap(children).flatMap(children));
  const tools = installs.flatMap(dir => children(path.join(dir, "VC", "Tools", "MSVC")));
  if (env.VCToolsInstallDir) tools.push(env.VCToolsInstallDir);
  // Never resolve link.exe on PATH. Git ships an unrelated executable with that name.
  const compiler = tools.some(dir => children(path.join(dir, "bin")).some(host =>
    ["link.exe", "cl.exe"].every(file => fs.existsSync(path.join(host, arch, file)))));
  const kits = roots.map(root => path.join(root, "Windows Kits", "10"));
  if (env.WindowsSdkDir) kits.push(env.WindowsSdkDir);
  return compiler && kits.some(dir => children(path.join(dir, "Lib")).some(version =>
    fs.existsSync(path.join(version, "um", arch, "kernel32.lib")) &&
    fs.existsSync(path.join(version, "ucrt", arch, "ucrt.lib"))));
}

export function preflight({ platform = process.platform, env = process.env, cwd,
  interactive = process.stdin.isTTY && process.stderr.isTTY && !env.CI,
  run = (file, args, options) => spawnSync(file, args, { env, cwd, encoding: "utf8", windowsHide: true, ...options }),
} = {}) {
  const works = (cmd, arg) => run(cmd, [arg]).status === 0;
  if (platform === "darwin") return works("xcode-select", "-p") && works("cc", "--version") ? null : help.darwin;
  if (platform === "linux") return ["cc", "gcc", "clang"].some(cmd => works(cmd, "--version")) ? null : help.linux;
  if (platform !== "win32") return null;

  const host = /^host: (\S+)/m.exec(run("rustc", ["-vV"]).stdout || "")?.[1];
  if (host && !host.endsWith("-msvc")) return null;
  const arch = { x86_64: "x64", i686: "x86", aarch64: "arm64" }[host?.split("-")[0]] ?? (process.arch === "ia32" ? "x86" : process.arch);
  if (hasMSVC(env, run, arch)) return null;
  if (interactive && env.LOCALAPPDATA && env.SystemRoot) {
    const winget = path.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "winget.exe");
    const choice = path.join(env.SystemRoot, "System32", "choice.exe");
    const prompt = "MSVC 또는 Windows SDK가 없습니다. Install Visual Studio 2022 C++ Build Tools and Windows SDK with winget?";
    if (works(winget, "--version") && run(choice, ["/M", prompt], { stdio: "inherit" }).status === 1) {
      const result = run(winget, installArgs, { stdio: "inherit" });
      if (result.status === 0 && hasMSVC(env, run, arch)) return null;
    }
  }
  return help.win32;
}

export function linkerFailure(output, platform = process.platform) {
  if (platform === "win32") {
    if (/link\.exe[\x60'": ]*(?:not found|cannot find|does not exist)|cannot find (?:the )?(?:linker )?.?link\.exe|usr[\\/]bin[\\/]link\.exe|link(?:\.exe)?: (?:extra operand|too many arguments|invalid option|unrecognized option|missing operand)|LNK1(?:104|181).*?(?:kernel32|user32|ucrt|advapi32)\.lib|(?:link\.exe|msvc)[^\r\n]*is not recognized/i.test(output)) return help.win32;
  } else if (/linker .?(?:cc|gcc|clang|ld).? not found|invalid active developer path|cannot find -lSystem/i.test(output)) {
    return help[platform] ?? null;
  }
  return null;
}
