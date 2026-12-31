/** graph — 파일·크레이트 사이의 역방향 의존 그래프와, 문자열로 적은 경로가 가리키는 파일 찾기. */
import path from "node:path";

export const dirOf = (file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
/** 저장소 기준 경로로 합친다. 저장소 밖이면 null. */
export function join(dir, relative) {
  const joined = path.posix.normalize(path.posix.join(dir || ".", relative)).replace(/\/$/, "");
  return joined === ".." || joined.startsWith("../") || joined.startsWith("/") ? null : joined === "." ? "" : joined;
}
/** 폴더째 읽거나 복사하는 의존. 그 파일을 직접 고쳤을 때만 따라가고, 거기서 더 거슬러 가지 않는다. */
export const FOLDER = "folder reference";
/** 어느 프로젝트에나 있는 문서. 이름만 적은 소스는 대개 사용자 프로젝트의 것을 가리킨다. */
export const PROJECT_DOC = /(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|SECURITY|LICEN[CS]E|NOTICE|AGENTS|CLAUDE)(?:[.-][\w-]+)*$/i;
const fold = (file) => file.normalize("NFC").toLowerCase();

export class Graph {
  #dependents = new Map();
  /** 무엇을 불러올지 실행해 봐야 아는 파일. 코드가 바뀌면 언제나 영향을 받는 것으로 본다. */
  opaque = new Set();

  add(from, to, via) {
    if (from === to) return;
    if (!this.#dependents.has(to)) this.#dependents.set(to, new Map());
    if ((this.#dependents.get(to).get(from) ?? FOLDER) === FOLDER) this.#dependents.get(to).set(from, via);
  }

  dependents(node) { return this.#dependents.get(node) ?? new Map(); }

  /** start 가 바뀌면 영향을 받는 모든 노드와, 거기까지의 가장 짧은 경로. */
  reach(start) {
    const from = new Map([[start, null]]), queue = [start];
    for (const node of queue) for (const [next, via] of this.dependents(node)) if (!from.has(next) && (via !== FOLDER || node === start)) { from.set(next, { node, via }); queue.push(next); }
    const trail = (node) => { const steps = []; for (let at = node; at !== start; at = from.get(at).node) steps.unshift({ node: at, via: from.get(at).via }); return [{ node: start, via: "changed" }, ...steps]; };
    return { nodes: from, trail };
  }
}

/** files 에는 지운 파일도 넣는다. 지운 파일을 아직 부르는 쪽도 영향을 받기 때문이다. */
export class Files {
  #folded = new Map();
  #names = new Map();
  #dirs = new Map();

  constructor(files) {
    this.all = files;
    const push = (map, key, file) => { if (map.has(key)) map.get(key).push(file); else map.set(key, [file]); };
    for (const file of files) {
      push(this.#folded, fold(file), file);
      push(this.#names, fold(path.posix.basename(file)), file);
      for (let dir = dirOf(file); dir; dir = dirOf(dir)) push(this.#dirs, dir, file);
    }
  }

  /** 대소문자와 유니코드 정규화만 다른 파일도 같은 것으로 본다. Windows·macOS 에서는 실제로 열린다. */
  exact(file) { return file === null ? [] : this.#folded.get(fold(file)) ?? []; }
  under(dir) { return dir === "" ? this.all : this.#dirs.get(dir) ?? []; }
  endingWith(tail) {
    const wanted = fold(tail);
    return (this.#names.get(wanted.slice(wanted.lastIndexOf("/") + 1)) ?? []).filter((file) => fold(file) === wanted || fold(file).endsWith(`/${wanted}`));
  }

  /** path.join 처럼 이어 붙인 인자. null 은 실행해 봐야 아는 부분이다. 앞부분도 모르는 것으로 보고 뒷부분이 맞는 파일을 고른다. */
  joined(parts) {
    let steps = [];
    for (const part of parts.flatMap((item) => (item === null ? [null] : item.split(/[\\/]+/)))) {
      if (part === "..") steps = []; else if (part !== "" && part !== ".") steps.push(part);
    }
    while (steps.length && steps[0] === null) steps.shift();
    if (!steps.length) return { files: [], folder: [] };
    const last = steps.at(-1), pattern = steps.map((step) => (step === null ? ".+" : fold(step).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/");
    const whole = new RegExp(`(?:^|/)${pattern}$`, "s"), files = last === null ? [] : this.endingWith(last).filter((file) => whole.test(fold(file)));
    if (files.length) return { files, folder: [] };
    return { files, folder: [...this.#dirs.keys()].filter((dir) => whole.test(fold(dir))).flatMap((dir) => this.under(dir)) };
  }

  /** 문자열 하나가 가리킬 수 있는 파일과, 폴더를 가리킬 때 그 안의 파일들. 경로 앞부분은 실행 중에 정해지므로 뒷부분이 같은 것을 모두 고른다. */
  mentioned(from, literal, { folders = false } = {}) {
    const found = new Map(), take = (files, via = "path reference") => { for (const file of files) if (!found.has(file)) found.set(file, via); };
    const look = (raw) => {
      const text = raw.replace(/\\+/g, "/").replace(/[?#].*$/s, "");
      const star = text.search(/[*{]/), relative = /^\.\.?\//.test(text);
      if (star >= 0) { if (relative) take(this.under(join(dirOf(from), text.slice(0, text.lastIndexOf("/", star) + 1)) ?? "\0")); return; }
      const near = relative ? join(dirOf(from), text) : null;
      const exact = this.exact(near);
      if (exact.length) return take(exact);
      if (relative && near) take(this.under(near), FOLDER);
      const parts = text.split("/").filter((part) => part && part !== "." && part !== "..");
      if (!parts.length) return;
      if (text.includes("/") || text.includes(".")) take(this.endingWith(parts.join("/")));
      if (folders || parts.length > 1) take(this.under(parts.join("/")), FOLDER);
    };
    if (literal.includes("\n")) { for (const line of literal.split("\n")) for (const word of line.split(/[\s"'`,;()=<>]+/)) if (word) look(word); return found; }
    look(literal);
    if (!found.size && /[\s"'`,;()=]/.test(literal)) for (const word of literal.split(/[\s"'`,;()=<>]+/)) if (word) look(word);
    return found;
  }
}
