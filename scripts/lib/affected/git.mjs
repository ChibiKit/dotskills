/** git — 비교할 두 시점의 변경 목록과, 그래프를 만들 파일 묶음(커밋 또는 작업 폴더)을 읽는다. 셸을 거치지 않는다. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const decoder = new TextDecoder("utf-8", { fatal: true });
/** 엄격한 UTF-8. 깨진 바이트가 있으면 던진다. */
export const utf8 = (bytes) => decoder.decode(bytes);

/** 리비전 이름으로 쓰는 글자만 받는다. 옵션(-)·범위(..)·셸 기호·빈칸은 받지 않는다. */
export const isRevision = (ref) => /^[\p{L}\p{N}_@][\p{L}\p{M}\p{N}_@./^~{}+#=-]*$/u.test(ref) && !ref.includes("..");

export function openGit(root) {
  const run = (cwd, args, input) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd, input, maxBuffer: Infinity, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const top = utf8(run(root, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
  return { top, git: (args, input) => run(top, args, input) };
}

const list = (bytes) => utf8(bytes).split("\0").filter(Boolean);
const commitOf = (git, ref) => utf8(git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`])).trim();

/**
 * @returns {{ base: string, head: string|null, changes: {file: string, deleted: boolean, special: boolean}[] }}
 * head 를 주지 않으면 커밋하지 않은 변경과 새 파일까지 넣은 작업 폴더를 본다.
 */
export function readChanges({ git }, { base, head }) {
  const to = head === undefined ? null : commitOf(git, head);
  const from = commitOf(git, base ?? `${to ?? "HEAD"}^`);
  const raw = list(git(["diff", "--raw", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", from, ...(to ? [to] : []), "--"]));
  const changes = new Map();
  for (let i = 0; i < raw.length; i += 2) {
    const [before, after, , , status] = raw[i].slice(1).split(" ");
    // 심볼릭 링크·서브모듈·충돌 중인 파일은 내용만으로 영향을 알 수 없다.
    changes.set(raw[i + 1], { file: raw[i + 1], deleted: status === "D", special: !/^[ADMT]$/.test(status) || [before, after].some((mode) => /^1[26]0000$/.test(mode)) });
  }
  if (!to) for (const file of list(git(["ls-files", "-z", "--others", "--exclude-standard"]))) changes.set(file, { file, deleted: false, special: false });
  return { base: from, head: to, changes: [...changes.values()].sort((a, b) => (a.file < b.file ? -1 : 1)) };
}

/** 경로가 저장소 밖을 가리키면 임시 폴더에 쓰지 않도록 멈춘다. */
const safe = (file) => !file.startsWith("/") && !file.split("/").some((part) => part === "" || part === "." || part === "..") && (process.platform !== "win32" || !/[\\:]/.test(file));

/** @returns {{ files: string[], links: string[], read: (files: string[]) => Map<string, Buffer> }} */
export function openSnapshot({ top, git }, commit) {
  const files = [], links = [], ids = new Map();
  for (const entry of commit ? list(git(["ls-tree", "-r", "-z", commit])) : list(git(["ls-files", "-z", "--stage"]))) {
    const tab = entry.indexOf("\t"), file = entry.slice(tab + 1), [mode, second, third] = entry.slice(0, tab).split(" ");
    if (!safe(file)) throw new Error(`unsafe path in the tree: ${JSON.stringify(file)}`);
    if (mode.startsWith("100")) { files.push(file); ids.set(file, commit ? third : second); } else links.push(file);
  }
  if (commit) return { files, links, read: (wanted) => readBlobs(git, wanted, ids) };
  const full = (file) => path.join(top, ...file.split("/"));
  const all = [...new Set([...files, ...list(git(["ls-files", "-z", "--others", "--exclude-standard"]))])];
  const present = all.filter((file) => fs.lstatSync(full(file), { throwIfNoEntry: false })?.isFile());
  return { files: present, links, read: (wanted) => new Map(wanted.map((file) => [file, fs.readFileSync(full(file))])) };
}

function readBlobs(git, wanted, ids) {
  const out = new Map();
  if (!wanted.length) return out;
  const bytes = git(["cat-file", "--batch"], wanted.map((file) => `${ids.get(file)}\n`).join(""));
  let at = 0;
  for (const file of wanted) {
    const end = bytes.indexOf(10, at), [, type, size] = bytes.toString("latin1", at, end).split(" ");
    if (type !== "blob") throw new Error(`cannot read ${file} from the commit`);
    out.set(file, bytes.subarray(end + 1, end + 1 + Number(size)));
    at = end + 2 + Number(size);
  }
  return out;
}
