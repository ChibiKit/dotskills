/** 명령들이 함께 쓰는 언어와 도움말의 규칙. 출력 언어를 고르고 키로 글을 찾는다. 이 플러그인만 따로 설치돼도 돌아야 해서 여기에 두고, scripts/lib/cli-i18n.mjs 가 가져다 쓴다. */

export const LANGS = ['en', 'ko'];
export const DEFAULT_LANG = 'en';

let systemLocale;
const intlLocale = () => (systemLocale ??= Intl.DateTimeFormat().resolvedOptions().locale);

/** DOTSKILLS_LANG > LC_ALL > LC_MESSAGES > LANG > 운영체제 로케일. 빈 값은 없는 것으로 보고, 번역이 없는 언어는 영어로 낸다. */
export function resolveLang(env = process.env, system = intlLocale) {
  const chosen = [env.DOTSKILLS_LANG, env.LC_ALL, env.LC_MESSAGES, env.LANG].find(value => value?.trim()) ?? system();
  const lang = String(chosen).trim().toLowerCase().split(/[-_.@]/)[0];
  return LANGS.includes(lang) ? lang : DEFAULT_LANG;
}

/** 글 속의 {이름} 을 값으로 바꾼다. 받지 않은 이름은 그대로 둔다. */
const fill = (text, params) => text.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(params, name) ? String(params[name]) : whole));

/** catalog 는 { 키: { en, ko } }. 그 언어의 글이 없으면 영어를, 모르는 키면 키를 그대로 낸다. */
export const createTranslator = catalog => (key, params = {}, lang = resolveLang()) => {
  const entry = Object.hasOwn(catalog, key) ? catalog[key] : {};
  return fill(entry[lang] ?? entry[DEFAULT_LANG] ?? key, params);
};

const holes = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))].sort().join();

/** 번역이 빠졌거나 언어마다 {이름} 이 다른 키. 시험이 빈 배열인지 본다. */
export const incompleteKeys = catalog => Object.entries(catalog)
  .filter(([, entry]) => LANGS.some(lang => !entry[lang]?.trim() || holes(entry[lang]) !== holes(entry[DEFAULT_LANG])))
  .map(([key]) => key);

/**
 * 도움말을 달라는 것인지. 값과 검색어를 도움말로 읽지 않는다.
 * --help 는 `--` 앞이면 어느 자리에서든 도움말이다(값은 -- 로 시작할 수 없다).
 * -h 는 맨 앞이거나 하위 명령 바로 뒤일 때만 도움말이다. search 뒤는 검색어 자리여서 -h 도 검색어다.
 */
export function wantsHelp(args) {
  const end = args.indexOf('--'), [first = '', second] = args;
  return (end < 0 ? args : args.slice(0, end)).includes('--help') || first === '-h' || (second === '-h' && first !== 'search' && !first.startsWith('-'));
}
