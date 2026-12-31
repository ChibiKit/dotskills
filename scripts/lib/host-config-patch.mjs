/**
 * host-config-patch — 설치 한 번에 호스트 설정 파일마다 한 번만 쓴다.
 *
 * 설치 단계들은 settings.json·hooks.json 같은 파일을 저마다 고친다. 여기서는 그 고침을 메모리에 모았다가 commit 때 파일마다 임시 파일 하나를 써서 바꿔 넣는다.
 * 중간에 멈춰도 디스크에는 설치 전 내용이 온전히 남고, 뜻이 같으면 쓰지 않으므로 사용자가 정한 줄바꿈과 들여쓰기도 그대로다.
 * 모으는 사이나 바꿔 넣기 직전에 다른 프로그램이 같은 파일을 고쳤으면 그 새 내용 위에 모든 고침을 다시 적용한다.
 * shortcut: 마지막 확인과 rename 사이의 짧은 틈에 쓴 것은 알아채지 못한다. 호스트가 설정 파일을 잠그는 방법을 정하면 그 잠금을 쓴다.
 */
import fs from "node:fs";
import { pathKey } from "../dotskills-config.mjs";
import { hostJson, needsAscii, writeTextAtomic } from "./hook-files.mjs";

// 바꿔 넣기 직전에 파일이 바뀌어 다시 하는 횟수의 상한.
const COMMIT_TRIES = 5;

const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };

/** 없는 파일은 빈 객체다. 객체가 아니거나 읽지 못하면 예외를 내, 손상된 사용자 설정을 덮지 않는다. */
function parse(text) {
  if (text === null) return {};
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { value = null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON 파싱 실패");
  return value;
}

/** JSON 글을 고친 새 글. 뜻이 그대로면 원래 글을 돌려준다. */
function editedJson(file, text, change) {
  const value = parse(text), before = JSON.stringify(value);
  change(value);
  return JSON.stringify(value) === before && !(text !== null && needsAscii(file, text)) ? text : hostJson(file, value);
}

export class HostConfigPatch {
  #files = new Map();
  #dry;
  #codec;

  /** codec 은 결정 훅을 엔진으로 돌리는 동안의 명령 글을 설치기가 아는 JS 꼴로 읽고, 쓸 때 되돌린다(hooks/mode.mjs 의 engineCodec). */
  constructor({ dry = false, codec = null } = {}) { this.#dry = dry; this.#codec = codec; }

  #decoded(file, text) {
    return text !== null && this.#codec?.covers(file) ? editedJson(file, text, (value) => this.#codec.decode(file, value)) : text;
  }

  #entry(file) {
    const key = pathKey(file);
    if (!this.#files.has(key)) {
      const disk = readText(file);
      this.#files.set(key, { file, disk, text: this.#decoded(file, disk), edits: [], after: [] });
    }
    return this.#files.get(key);
  }

  #apply(file, edit) {
    const entry = this.#entry(file), next = edit(entry.text), changed = next !== entry.text;
    entry.text = next;
    // 지금은 바꿀 것이 없어도 적어 둔다. 그사이 파일이 바뀌면 다시 적용해야 한다.
    entry.edits.push(edit);
    return changed;
  }

  /** 글을 고친다. change 는 지금 글(없으면 빈 글)을 받아 새 글을 돌려준다. 다시 불릴 수 있으므로 밖의 값을 바꾸면 안 된다. */
  editText(file, change) {
    return this.#apply(file, (text) => { const next = change(text ?? ""); return text === null && next === "" ? null : next; });
  }

  /** JSON 을 고친다. change 가 돌려준 값을 result 로 받는다. */
  editJson(file, change) {
    let result;
    const changed = this.#apply(file, (text) => editedJson(file, text, (value) => { result = change(value); }));
    return { changed, result };
  }

  /** 이 파일을 쓴 다음에만 할 일. 쓰지 못했으면 하지 않는다. */
  after(file, run) { this.#entry(file).after.push(run); }

  #commitOne(entry, encode) {
    for (let tries = 1; tries <= COMMIT_TRIES; tries++) {
      const disk = readText(entry.file), next = this.#next(entry, disk, encode);
      if (next === disk) return false;
      if (writeTextAtomic(entry.file, next, () => readText(entry.file) === disk)) return true;
    }
    throw new Error("다른 프로그램이 이 파일을 계속 고치고 있어 덮어쓰지 않았습니다. 잠시 뒤 다시 실행하십시오");
  }

  /** 디스크의 글 disk 에 고침을 적용한 글. 뜻이 같으면 disk 그대로다. */
  #next({ file, edits, ...entry }, disk, encode) {
    const pending = disk === entry.disk ? entry.text : edits.reduce((text, edit) => edit(text), this.#decoded(file, disk));
    const next = encode && pending !== null && this.#codec.covers(file) ? editedJson(file, pending, (value) => this.#codec.encode(file, value)) : pending;
    // 엔진 꼴을 풀었다가 되돌리기만 한 것은 글이 달라 보여도 고친 것이 아니다.
    const same = next === disk || (disk !== null && this.#codec?.covers(file) && !needsAscii(file, disk) && JSON.stringify(parse(next)) === JSON.stringify(parse(disk)));
    return same ? disk : next;
  }

  /** 모은 것을 파일마다 한 번에 쓴다. 한 파일을 쓰지 못해도 나머지는 쓰고, 쓰지 못한 파일은 failed 로 돌려준다. dry 면 아무것도 쓰지 않는다. */
  commit() {
    const written = [], failed = [], notes = [];
    if (!this.#dry) {
      const encode = this.#codec?.ready() ?? false;
      // 엔진을 쓸 수 없으면 이번에 고치지 않은 파일의 등록도 JS 로 돌려놓는다.
      if (this.#codec && !encode) { notes.push(this.#codec.fallBack()); for (const file of this.#codec.files) try { this.#entry(file); } catch { /* 읽지 못하는 파일은 두고, 고치려던 단계가 알린다. */ } }
      for (const entry of this.#files.values()) {
        try { if (this.#commitOne(entry, encode)) written.push(entry.file); } catch (error) { failed.push(entry.file); notes.push(`오류: 설정을 쓰지 못했습니다(${entry.file}): ${error.message}`); continue; }
        try { for (const run of entry.after) run(); } catch (error) { notes.push(`오류: 설정을 쓴 뒤의 정리를 마치지 못했습니다(${entry.file}): ${error.message}`); }
      }
    }
    this.#files.clear();
    return { ok: !notes.some((line) => line.startsWith("오류:")), written, failed, notes };
  }
}

/** 설치 목록에 적을 훅 등록. 쓰지 못한 파일(failed)의 것은 이번 것(records) 대신 전에 적은 것(recorded)을 둔다. */
export function writtenRecords(records, recorded = [], failed = []) {
  const missed = new Set(failed.map(pathKey)), isMissed = (item) => missed.has(pathKey(item.file));
  return [...records.filter((item) => !isMissed(item)), ...recorded.filter(isMissed)];
}

/** 설치 단계를 configs 와 함께 돌린다. 받은 것이 없으면(단계 하나만 부를 때) 새로 만들어 끝에 바로 쓴다. */
export const patching = (register) => (options = {}) => {
  if (options.configs) return register(options);
  const configs = new HostConfigPatch({ dry: options.dry }), result = register({ ...options, configs }), { ok, notes, failed } = configs.commit();
  return { ...result, ...(result.records && { records: writtenRecords(result.records, options.recorded, failed) }), ok: result.ok !== false && ok, notes: [...result.notes, ...notes] };
};
