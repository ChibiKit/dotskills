import fs from "node:fs";
import path from "node:path";

function usable(file, executable = false) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (executable && process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

export function findCodex(explicit = process.env.DOTSKILLS_CODEX_BIN) {
  if (explicit) {
    const file = path.resolve(explicit);
    return usable(file) ? file : null;
  }
  const extensions = process.platform === "win32" ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const file = path.resolve(dir, `codex${ext}`);
      if (usable(file, true)) return file;
    }
  }
  return null;
}

export function codexCommand(file, args) {
  let target = file;
  if (/\.(?:cmd|bat)$/i.test(target)) {
    const content = fs.readFileSync(target, "utf8");
    const matches = [...content.matchAll(/%(?:dp0%|~dp0)[\\/]?([^"\r\n%]*?\.(?:js|mjs|cjs|exe))(?=["\s%]|$)/gi)];
    const match = matches.find(item => /\.(?:js|mjs|cjs)$/i.test(item[1])) || matches.find(item => !/^node\.exe$/i.test(item[1]));
    if (!match) throw new Error("셸 없이 띄울 수 없는 Codex shim입니다");
    target = path.resolve(path.dirname(file), match[1].replace(/[\\/]+/g, path.sep));
    if (!usable(target)) throw new Error("Codex shim 대상을 찾지 못했습니다");
  }
  if (/\.(?:mjs|cjs|js)$/i.test(target)) {
    const node = path.join(path.dirname(file), "node.exe");
    return { file: process.platform === "win32" && usable(node) ? node : process.execPath, args: [target, ...args] };
  }
  return { file: target, args };
}
