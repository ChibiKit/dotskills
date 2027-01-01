// Interface language: picks a locale, loads its dictionary, and rewrites every translated text in place when it changes.
// In-place rewriting keeps half-typed text, open dialogs and scroll positions, which a full re-render would lose.
import en from "./locales/en.js";

/** Every language names itself, so a person can find their own in any current language. */
export const LOCALES = [
  ["en", "English"], ["ko", "한국어"], ["ja", "日本語"], ["zh-CN", "简体中文"],
  ["zh-TW", "繁體中文"], ["es", "Español"], ["fr", "Français"], ["de", "Deutsch"],
];
export const SUPPORTED_LOCALES = LOCALES.map(([code]) => code);
const STORAGE_KEY = "dotskills.hub.lang";

let current = "en";
let dictionary = en;
let requested;

export const locale = () => current;

/* ---------- Choosing a language ---------- */

/** Maps a BCP 47 tag such as `zh-Hant-HK` to a supported locale. A script says more than a region, so it is read first. */
export function matchLocale(tag) {
  const [language, ...rest] = String(tag).toLowerCase().replaceAll("_", "-").split("-");
  if (language !== "zh") return SUPPORTED_LOCALES.find((code) => code === language);
  if (rest.includes("hant")) return "zh-TW";
  if (rest.includes("hans")) return "zh-CN";
  return rest.some((part) => ["tw", "hk", "mo"].includes(part)) ? "zh-TW" : "zh-CN";
}

/** The saved choice, then the browser's languages in order, then English. */
export function resolveInitialLocale() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (SUPPORTED_LOCALES.includes(saved)) return saved;
  } catch { /* storage can be disabled; the browser's languages still work */ }
  const preferred = [...(navigator.languages ?? []), navigator.language].filter(Boolean);
  return preferred.map(matchLocale).find(Boolean) ?? "en";
}

/** Rejects when the dictionary cannot be loaded, and then the current language stays. The last call wins. */
export async function setLocale(code) {
  if (!SUPPORTED_LOCALES.includes(code)) throw new Error(`Unsupported locale: ${code}`);
  requested = code;
  const next = code === "en" ? en : (await import(`./locales/${code}.js`)).default;
  if (requested !== code) return;
  [current, dictionary] = [code, next];
  document.documentElement.lang = code;
  try { localStorage.setItem(STORAGE_KEY, code); } catch { /* the choice lasts until the page is closed */ }
  window.dispatchEvent(new CustomEvent("hub:locale-changed", { detail: { lang: code } }));
}

/* ---------- Messages: a function that returns the text in the current language ---------- */

const valueOf = (value) => String(typeof value === "function" ? value() : value ?? "");

/** The text right now. Values may be messages themselves. */
export function t(key, vars = {}) {
  return (dictionary[key] ?? en[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => valueOf(vars[name]));
}

/** The same text as a message, which follows the language once it is on the page. */
export const tr = (key, vars) => () => t(key, vars);

/** Picks `<key>.one` or `<key>.other` by the plural rules of the language. `{count}` is filled in. */
export const trn = (key, count, vars) => () => t(`${key}.${new Intl.PluralRules(current).select(count) === "one" ? "one" : "other"}`, { ...vars, count: number(count) });

/** A name the server sends, e.g. a status. One without a translation is shown as it came. */
export const label = (group, name, vars) => () => (Object.hasOwn(en, `${group}.${name}`) ? t(`${group}.${name}`, vars) : String(name));

/** Whether `label` has a text for this name and a value for every {placeholder} in it. */
export const sayable = (group, name, vars) => Object.hasOwn(en, `${group}.${name}`)
  && [...en[`${group}.${name}`].matchAll(/\{(\w+)\}/g)].every(([, hole]) => vars[hole] !== undefined);

/** Text for searching: letter case and composed or decomposed letters (a Mac may paste `가` as two) make no difference. */
export const fold = (text) => text.normalize("NFC").toLowerCase();

export const number = (value, options) => () => value.toLocaleString(current, options);

/* ---------- Keeping the page in step ---------- */

const texts = new WeakMap(); // text node -> message
const attributes = new WeakMap(); // element -> Map(attribute name -> message)

export function textNode(message) {
  const node = document.createTextNode(message());
  texts.set(node, message);
  return node;
}

export function setMessage(el, name, message) {
  if (!attributes.has(el)) attributes.set(el, new Map());
  attributes.get(el).set(name, message);
  el.setAttribute(name, message());
}

/** Connects the elements written in index.html. */
export function applyStaticI18n(root) {
  for (const el of root.querySelectorAll("[data-i18n]")) el.replaceChildren(textNode(tr(el.dataset.i18n)));
  for (const el of root.querySelectorAll("[data-i18n-aria-label]")) setMessage(el, "aria-label", tr(el.dataset.i18nAriaLabel));
}

/** Rewrites every message under `root` in the current language. */
export function relabel(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const message = texts.get(node);
    if (message) node.textContent = message();
    for (const [name, value] of attributes.get(node) ?? []) node.setAttribute(name, value());
  }
}
