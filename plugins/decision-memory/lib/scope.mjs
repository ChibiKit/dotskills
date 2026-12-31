/** 기록의 스코프가 도구 호출의 대상(경로·명령·위임 글)에 걸리는지 본다. */
import fs from 'node:fs';
import path from 'node:path';
import { projectId, repoRoot } from './project.mjs';

const slash = text => text.replaceAll('\\', '/');
const wordsOf = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const isPath = term => !/\s/.test(term) && /[/*]|\.[A-Za-z]\w{0,5}$/.test(term);
/** 어디에나 걸리는 말. 저장소 이름도 여기에 더한다. */
const WIDE = ['*', '**', 'all', 'global', 'project', 'repo', '전체', '공통'];
const IN_TEXT = /`([^`\n]{2,80})`|((?:[\w.@-]+\/)+[\w.@*-]*|(?<![\w.])[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|rs|py|json|md|toml|ya?ml|sh|ps1|sql|css|html))(?!\w)/g;

// 인자 하나를 낱 경로로 가르는 자리. 드라이브 글자의 ':' 는 남기고 리비전·마운트의 ':' 는 가른다.
const SEPARATORS = /[\s<>,;|&()'"`=]+|(?<!(?:^|[\s<>,;|&()'"`=])[A-Za-z]):/;
const QUOTED = /"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`/g;
const quotedIn = text => [...text.matchAll(QUOTED)].map(([, double, single, back]) => double ?? single ?? back);
const piecesOf = text => text.split(SEPARATORS).filter(Boolean);
const EXTENSION = /\.[A-Za-z]\w{0,5}$/;
// 이 셸에 -c 로 넘긴 글은 경로가 아니라 명령이다.
const NESTED_SHELL = /(?:^|[\\/])(?:bash|sh|zsh|dash|cmd|powershell|pwsh)(?:\.exe)?$/i;
const SCRIPT_FLAG = /^(?:-[a-z]*c|-command|\/c)$/i;

/**
 * 공백이 든 글이 명령이나 문장이 아니라 경로 하나인지 본다.
 * shortcut: 따옴표 안의 글은 모양으로 가른다. 명령이 경로로 읽히는 일이 보이면 중첩 셸의 글을 다시 낱말로 나눠 읽는다.
 */
function isSpacedPath(value, dir) {
  const text = slash(value).trim();
  if (!/\s/.test(text) || /[<>|;&"'`\n]/.test(text) || !(/[/*]/.test(text) || EXTENSION.test(text))) return false;
  const words = text.split(/\s+/);
  // 앞 낱말이 확장자로 끝나면 파일 여럿을 나열한 것이다.
  if (words.slice(0, -1).some(word => EXTENSION.test(word))) return false;
  // 첫 낱말에 '/' 가 없는데 뒤에 있으면, 첫 폴더가 실제로 있을 때만 경로로 본다. 아니면 `cp ./src …` 같은 명령이다.
  return words[0].includes('/') || !text.includes('/') || fs.existsSync(path.resolve(dir, text.split('/')[0]));
}

/**
 * 명령의 낱말에서 경로 후보를 하나씩 꺼낸다. 적힌 그대로의 후보에, 경로처럼 생겼거나 실제로 있는 이름은 저장소 루트 기준으로 바꾼 것을 더한다.
 * shortcut: 명령 안의 cd 는 따라가지 않는다. 그런 명령이 스코프를 비켜 가는 일이 보이면 명령 순서대로 폴더를 옮긴다.
 */
function commandPaths(tokens, dir, root) {
  const found = new Set();
  const nested = NESTED_SHELL.test(tokens[0]);
  for (const [index, token] of tokens.entries()) {
    // 옵션 값·리다이렉션·쉼표 목록·bash -c 의 글 안에 든 경로도 꺼낸다.
    const bare = token.replace(/^-[\w-]+[:=]/, '');
    const script = nested && SCRIPT_FLAG.test(tokens[index - 1] ?? '');
    const spaced = [...(script ? [] : [bare]), ...quotedIn(bare)].filter(value => isSpacedPath(value, dir));
    const pieces = piecesOf(bare);
    for (const value of [...spaced, ...pieces]) found.add(value);
    const named = [...spaced, ...pieces.filter(piece => isPath(slash(piece)))];
    if (!script && fs.existsSync(path.resolve(dir, token))) named.push(token);
    for (const value of named) {
      // 집·변수에서 시작하는 경로는 어느 폴더인지 모르므로 적힌 그대로만 견준다.
      if (/^[~$%]/.test(value)) continue;
      const full = path.resolve(dir, slash(value)), relative = path.relative(root, full);
      if (relative) found.add(relative.startsWith('..') || path.isAbsolute(relative) ? full : relative);
    }
  }
  return [...found];
}

/**
 * 경로 글로브는 낱 경로(`paths`)에만, 낱말 스코프는 글 전체(`words`)에 견준다. 명령 한 줄에 글로브를 대면 두 인자를 가로질러 맞는다.
 * 저장소 바깥쪽 폴더 이름은 대상이 아니므로 뗀다.
 */
export function unitsOf({ paths, texts, commands, dir }, cwd) {
  const root = repoRoot(cwd), from = path.resolve(cwd, dir ?? ''), prefix = `${slash(root).toLowerCase()}/`;
  const normal = raw => slash(raw).toLowerCase().replaceAll(prefix, '');
  const files = paths.map(file => path.resolve(cwd, file)), inCommands = commands.flatMap(tokens => commandPaths(tokens, from, root));
  const inTexts = texts.flatMap(text => [...piecesOf(normal(text)), ...quotedIn(text).filter(value => isSpacedPath(value, from)).map(normal)]);
  return {
    paths: [...[...files, ...inCommands].map(normal), ...inTexts],
    words: [...files, ...texts, ...commands.map(tokens => tokens.join(' ')), ...inCommands].map(raw => new Set(wordsOf(normal(raw)))),
  };
}

function pathPattern(term) {
  const body = slash(term).toLowerCase().replace(/^(?:\.?\/|\*\*\/)+/, '').replace(/\/(?:\*\*)?$/, '')
    .replace(/[.+^${}()|[\]\\?]/g, '\\$&')
    // /**/ 는 폴더가 하나도 없어도 맞는다.
    .replace(/\/(?:\*{2,}\/)+|\*+/g, glob => (glob.startsWith('/') ? '/(?:.*/)?' : glob.length > 1 ? '.*' : '[^/]*'));
  return new RegExp(`(?:^|/)${body}(?=$|/)`);
}

function hits(term, units) {
  if (isPath(slash(term))) { const pattern = pathPattern(term); return units.paths.some(file => pattern.test(file)); }
  // 옵션은 순서와 묶는 법이 제각각이라 뺀다.
  const words = wordsOf(term.split(/\s+/).filter(word => !word.startsWith('-')).join(' '));
  // 한글은 조사가 붙으므로 앞부분만 맞으면 같은 낱말로 본다.
  const has = (unit, word) => unit.has(word) || (/[^\x00-\x7f]/.test(word) && [...unit].some(other => other.startsWith(word)));
  return words.length > 0 && units.words.some(unit => words.every(word => has(unit, word)));
}

export const wideNames = cwd => new Set([...WIDE, path.basename(repoRoot(cwd)).toLowerCase(), projectId(cwd).replace(/-[0-9a-f]{8}$/, '').toLowerCase()]);

/**
 * 스코프를 적지 않은 막는 등급은 저장소 전체에 걸린다. 일반 기록까지 그렇게 하면 전체를 쏟아내게 된다.
 * 스코프를 적었으면 그것만 본다. 본문의 경로와 `명령` 은 적지 않은 일반 기록에만 쓴다.
 */
export function inScope({ scope, text, tier }, units, wide) {
  const declared = String(scope ?? '').split(/[,;\n]/).map(term => term.trim()).filter(term => term && !wide.has(term.toLowerCase()));
  if (declared.length) return declared.some(term => hits(term, units));
  return tier === 'block' || [...text.matchAll(IN_TEXT)].some(([, quoted, file]) => hits(quoted ?? file, units));
}
