// Hub shell: DOM helper, API client, router, SSE connection, dialogs and drawer.
// Views never import this file. They receive everything through `ctx`, so there is no import cycle.
import { LOCALES, applyStaticI18n, label, locale, number, relabel, resolveInitialLocale, setLocale, setMessage, textNode, tr } from "./i18n.js";
import { errorDetail } from "./messages.js";
import { createSpecsView } from "./specs.js";
import { createBoardView } from "./board.js";
import { createArtifactsView } from "./artifacts.js";
import { createGuardrails } from "./guardrails.js";

const HUMAN = "human";
const EVENT_PAGE = 100;
const EVENT_KEEP = 200;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;
const READ_TIMEOUT_MS = 30_000; // the next read waits for this one, so an answer that never comes has to fail
// EventSource only delivers named events that have a listener. A kind missing here is still
// picked up: the next known event exposes a gap in `seq`, and the gap is read from /api/events.
const EVENT_KINDS = [
  "claim.acquired", "claim.released", "claim.conflict", "stamp.recorded", "artifact.added", "artifact.deleted", "agent.log", "checkpoint", "constraint.added",
  "spec.created", "spec.proposed", "spec.updated", "spec.approved", "spec.revised", "spec.deleted", "conflict.detected", "conflict.resolved",
  "issue.created", "issue.updated", "issue.claimed", "issue.status", "issue.imported", "issue.deleted", "linear.project", "linear.issue", "linear.comment",
];
const PRIORITIES = ["p0", "p1", "p2", "p3"];

const byId = (id) => document.getElementById(id);

/* ---------- DOM: text always goes through text nodes, never through an HTML parser ---------- */

const FORBIDDEN_PROPS = new Set(["innerHTML", "outerHTML", "srcdoc", "style"]);

/** Optional children are written as `condition && node`, so the empty results are dropped here. A function is a message that follows the language. */
const present = (children) => children.flat(3).filter((child) => child !== undefined && child !== null && child !== false)
  .map((child) => (typeof child === "function" ? textNode(child) : child));
const setChildren = (el, ...children) => el.replaceChildren(...present(children));

/** h("div.card.is-open", { onclick, title }, "text", child, null) */
function h(selector, props, ...children) {
  const [tag, ...classes] = selector.split(".");
  const el = document.createElement(tag);
  if (classes.length) el.className = classes.join(" ");
  for (const [key, value] of Object.entries(props ?? {})) {
    if (FORBIDDEN_PROPS.has(key)) throw new Error(`h(): ${key} is not allowed`);
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) {
      if (typeof value !== "function") throw new Error(`h(): ${key} must be a function`);
      el.addEventListener(key.slice(2), value);
    } else if (key === "value") el.value = value;
    else if (typeof value === "function") setMessage(el, key, value);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  el.append(...present(children));
  return el;
}

const empty = (title, hint, action) => h("div.empty", null, h("p.empty-title", null, title), hint && h("p", null, hint), action);
const retryButton = (action) => h("button.btn", { type: "button", onclick: () => attempt(action) }, tr("action.retry"));

/** Remembers the focused control. `data-key` finds the one that replaced it if the page was redrawn since. */
function keepFocus() {
  const el = document.activeElement;
  const key = el?.closest("[data-key]")?.dataset.key;
  return () => (el?.isConnected ? el : key && document.querySelector(`[data-key="${CSS.escape(key)}"]`))?.focus({ preventScroll: true });
}

const drawn = new WeakMap(); // element -> what it showed last

/** Rebuilds `el` only when `state` changed, so an unrelated event moves neither the focus nor the scroll position. */
function redraw(el, state, build) {
  const next = JSON.stringify(state);
  if (drawn.get(el) === next) return;
  drawn.set(el, next);
  const back = el.contains(document.activeElement) ? keepFocus() : undefined;
  build();
  back?.();
}

const supersededPill = ({ supersededBy }) => h("span.badge.superseded", { title: tr("node.supersededHint") }, supersededBy ? tr("node.supersededBy", { id: supersededBy }) : tr("node.superseded"));

/* ---------- API ---------- */

/** A failure worth showing. `detail` is a message, the server's own words, or missing when the title says it all; `code` is missing when the page itself found the problem. */
class HubProblem extends Error {
  constructor(detail, code) {
    super(typeof detail === "function" ? detail() : detail ?? "");
    this.detail = detail;
    this.code = code;
  }
}
const problem = (detail) => new HubProblem(detail);

let csrfToken = document.querySelector('meta[name="dotskills-token"]').content;

async function request(method, url, body, extraHeaders) {
  const headers = { Accept: "application/json", ...extraHeaders };
  if (method !== "GET") headers["X-Dotskills-Token"] = csrfToken;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: method === "GET" ? AbortSignal.timeout(READ_TIMEOUT_MS) : undefined });
  } catch {
    throw new HubProblem(tr("error.networkDetail"), "network");
  }
  const reply = await response.json().catch(() => null);
  if (typeof reply?.ok !== "boolean") throw new HubProblem(tr("error.replyDetail", { status: response.status }), "bad_response");
  if (!reply.ok) throw new HubProblem(errorDetail(reply.error ?? {}), reply.error?.code ?? "unknown");
  return reply.data;
}

const identify = async () => { const { version, dbPath } = await request("GET", "/api/health"); return `${version} ${dbPath}`; };
/** The server this page came from. It stays unknown when the first answer is lost, and then no token is renewed. */
const openedOn = identify().catch(() => undefined);

/** A restarted server has a new token. Another version or another database is not the server this page was made for. */
async function renewToken() {
  const origin = await openedOn;
  if (!origin || await identify() !== origin) return false;
  const page = await fetch("/").then((response) => response.text());
  const token = /name="dotskills-token" content="([^"]+)"/.exec(page)?.[1];
  if (!token || token === csrfToken) return false;
  csrfToken = token;
  return true;
}

/** The server checks the token before it reads the body, so a request refused with `csrf_invalid` wrote nothing and can be sent again. */
async function api(method, url, body, extraHeaders) {
  const used = csrfToken;
  try {
    return await request(method, url, body, extraHeaders);
  } catch (error) {
    if (error.code !== "csrf_invalid") throw error;
    if (used === csrfToken && !await renewToken().catch(() => false) && used === csrfToken) throw error;
    return request(method, url, body, extraHeaders);
  }
}

/** One per open form. The same submission sent again carries the same key, so the server creates it once; a changed one gets a new key. */
function creation() {
  let sent, key;
  return (url, body) => {
    const next = JSON.stringify([url, body]);
    if (next !== sent) [sent, key] = [next, crypto.randomUUID()];
    return api("POST", url, body, { "Idempotency-Key": key });
  };
}

/** Accepts both a bare value and one wrapped under its own name ({ spec: {...} }). */
const pick = (data, key) => data?.[key] ?? data;
const seg = encodeURIComponent;

/* ---------- Formatting ---------- */

function timeEl(value) {
  const date = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  if (!value || Number.isNaN(date.getTime())) return h("span.time", null, value ? String(value) : "");
  const text = () => {
    const seconds = (date.getTime() - Date.now()) / 1000;
    const [unit, size] = [["day", 86400], ["hour", 3600], ["minute", 60]].find(([, n]) => Math.abs(seconds) >= n) ?? [];
    return unit ? new Intl.RelativeTimeFormat(locale(), { numeric: "auto", style: "narrow" }).format(Math.round(seconds / size), unit) : tr("time.now")();
  };
  return h("time.time", { datetime: date.toISOString(), title: () => date.toLocaleString(locale()) }, text);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  const [unit, size] = bytes < 1024 ** 2 ? ["KB", 1024] : ["MB", 1024 ** 2];
  const amount = number(bytes / size, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return () => `${amount()} ${unit}`;
}

const statusLabel = (status) => label("status", status);
const statusBadge = (status) => h("span.badge.status", { "data-status": status }, statusLabel(status));

/* ---------- Toasts: one confirmation at a time, while errors stay until they expire ---------- */

function toast(message, tone = "ok") {
  const item = h("div.toast", { "data-tone": tone }, message);
  // An error must not hide that something was just saved.
  if (tone === "ok") byId("toasts").querySelector('[data-tone="ok"]')?.remove();
  byId("toasts").append(item);
  setTimeout(() => item.remove(), tone === "error" ? 8000 : 3500);
}

const errorText = (error) => (error.code && error instanceof HubProblem
  ? tr(error.detail ? "error.format" : "error.short", { title: label("error", error.code), detail: error.detail, code: error.code })
  : error.detail ?? error.message);

/** Runs an action, reports its failure, and tells the caller whether it worked. */
async function attempt(action) {
  try {
    await action();
    return true;
  } catch (error) {
    toast(errorText(error), "error");
    return false;
  }
}

const errorLine = () => h("p.form-error", { role: "alert", hidden: true });
function showFailure(line, failure) {
  setChildren(line, errorText(failure));
  line.hidden = false;
}

/** Runs one action at a time for the buttons around `line`. A dialog covers the toasts, so a failure is shown in `line`. */
const exclusive = (line) => async (action) => {
  const buttons = [...line.parentElement.querySelectorAll("button:enabled")];
  if (!buttons.length) return; // another action is running
  const back = keepFocus();
  line.hidden = true;
  for (const button of buttons) button.disabled = true;
  try {
    await action();
  } catch (failure) {
    showFailure(line, failure);
  } finally {
    for (const button of buttons) button.disabled = false;
    if (document.activeElement === document.body) back();
  }
};

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(tr("app.copied"));
  } catch {
    toast(tr("app.copyBlocked"), "error");
  }
}

/* ---------- Forms and dialogs ---------- */

const toLines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);

function control(field) {
  const common = { name: field.name, required: field.required, placeholder: field.placeholder };
  switch (field.type ?? "text") {
    case "text": return h("input", { ...common, type: "text", value: field.value ?? "", autocomplete: "off" });
    case "file": return h("input", { ...common, type: "file", accept: field.accept });
    case "textarea": return h("textarea", { ...common, rows: field.rows ?? 3, value: field.value ?? "" });
    case "lines": return h("textarea.mono", { ...common, rows: field.rows ?? 2, value: (field.value ?? []).join("\n") });
    case "select": {
      const options = field.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option));
      return h("select", { ...common, value: undefined }, options.map(({ value, label }) => h("option", { value, selected: value === (field.value ?? "") }, label)));
    }
    default: throw new Error(`Unknown field type: ${field.type}`);
  }
}

/** Runs `action` with every control of the form locked, because what is typed after the values were read would be lost. */
async function locked(form, action) {
  const controls = [...form.querySelectorAll("input:enabled, textarea:enabled, select:enabled, button:enabled")];
  const back = keepFocus();
  for (const el of controls) el.disabled = true;
  try {
    await action();
  } finally {
    for (const el of controls) el.disabled = false;
    if (document.activeElement === document.body) back();
  }
}

/**
 * Builds a form from a field list. `onSubmit` gets the values by name; optional fields left empty are omitted
 * unless the field sets `keepEmpty` (used when editing, where clearing a field is a change).
 * A field nobody touched gives back its own value: the browser changes line breaks and `trim` changes the rest.
 */
function buildForm({ fields, submitLabel, onSubmit }) {
  const controls = new Map(fields.map((field) => [field, control(field)]));
  const filled = new Map(fields.map((field) => [field, controls.get(field).value]));
  const typed = (field, el) => (field.type === "file" ? el.files[0] : field.type === "lines" ? toLines(el.value) : el.value.trim());
  const error = errorLine();
  const submit = h("button.btn.btn-primary", { type: "submit" }, submitLabel);
  const read = () => {
    const values = {};
    for (const [field, el] of controls) {
      const value = field.value && el.value === filled.get(field) ? field.value : typed(field, el);
      const isEmpty = !value || value.length === 0;
      if (!isEmpty || field.keepEmpty) values[field.name] = value;
    }
    return values;
  };
  const form = h("form.form", {
    onsubmit: async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      error.hidden = true;
      try {
        const values = read();
        // The browser accepts a required field that holds only spaces.
        const blank = fields.find((field) => field.required && !(field.name in values));
        if (blank) throw problem(label("errorDetail", "empty_field", { field: blank.label }));
        await locked(form, () => onSubmit(values, form));
      } catch (failure) {
        showFailure(error, failure);
      }
    },
  },
  h("div.form-grid", null, fields.map((field) => h(field.half ? "label.field.half" : "label.field", null,
    h("span.field-label", null, field.label, !field.required && h("span.optional", null, " ", tr("form.optional"))),
    controls.get(field),
    field.hint && h("span.hint", null, field.hint)))),
  error,
  h("div.form-actions", null, submit));
  return form;
}

function openDialog({ title, content, wide = false }) {
  const back = keepFocus();
  const closed = () => {
    dialog.remove();
    if (document.activeElement === document.body) back(); // the browser cannot return to a button that was redrawn
  };
  const dialog = h(wide ? "dialog.dialog.wide" : "dialog.dialog", { "aria-label": title, onclose: closed },
    h("header.dialog-head", null, h("h2", null, title),
      h("button.btn.btn-icon.btn-quiet", { type: "button", "aria-label": tr("action.close"), onclick: () => dialog.close() }, "✕")),
    h("div.dialog-body", null, content));
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

let opening = false;

/** For a dialog that reads something before it opens: a second press during the read, or behind the open dialog, does nothing. */
async function openOnce(open) {
  if (opening || document.querySelector("dialog[open]")) return;
  opening = true;
  try { await open(); } finally { opening = false; }
}

function formDialog({ title, onSubmit, ...form }) {
  const dialog = openDialog({
    title,
    content: buildForm({ ...form, onSubmit: async (values, el) => { await onSubmit(values, el); dialog.close(); } }),
  });
  dialog.querySelector("input, textarea, select")?.focus();
}

/* ---------- Drawer (one at a time) ---------- */

let drawerState = null;
const coversPage = matchMedia("(max-width: 640px)"); // the drawer is 640px wide, so nothing behind it is visible

/** While the drawer covers the whole page, the controls behind it cannot be reached. */
function syncDrawer() {
  const drawer = byId("drawer");
  const modal = Boolean(drawerState) && coversPage.matches;
  for (const el of document.querySelectorAll(".skip-link, .topbar, main")) el.inert = modal;
  if (modal) drawer.setAttribute("aria-modal", "true");
  else drawer.removeAttribute("aria-modal");
  if (modal && !document.querySelector("dialog[open]") && !drawer.contains(document.activeElement)) drawer.focus({ preventScroll: true });
}

function wrapDrawerFocus(event) {
  const drawer = byId("drawer");
  if (event.key !== "Tab" || !drawer.matches("[aria-modal]")) return;
  const controls = [...drawer.querySelectorAll("a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary")].filter((el) => el.checkVisibility());
  const [edge, next] = event.shiftKey ? [controls[0], controls.at(-1)] : [controls.at(-1), controls[0]];
  if (document.activeElement !== edge && !(event.shiftKey && document.activeElement === drawer)) return;
  event.preventDefault();
  next.focus();
}

function openDrawer({ title, content, onClose }) {
  const returnTo = drawerState?.returnTo ?? keepFocus();
  const drawer = byId("drawer");
  drawerState = { returnTo, onClose, hash: location.hash };
  drawer.replaceChildren(
    h("header.drawer-head", null, h("div.drawer-title", { id: "drawer-title" }, title),
      h("button.btn.btn-icon.btn-quiet", { type: "button", "aria-label": tr("action.closePanel"), onclick: () => closeDrawer() }, "✕")),
    h("div.drawer-body", null, content));
  drawer.hidden = false;
  drawer.focus({ preventScroll: true });
  syncDrawer();
}

/** `navigated` means the address already changed, so the owner must not change it again. */
function closeDrawer({ navigated = false } = {}) {
  if (!drawerState) return;
  const { returnTo, onClose } = drawerState;
  drawerState = null;
  byId("drawer").hidden = true;
  byId("drawer").replaceChildren();
  syncDrawer();
  returnTo();
  if (!navigated) onClose?.();
}

/* ---------- Shared create dialogs ---------- */

async function specOptions(emptyLabel) {
  const specs = pick(await api("GET", "/api/specs"), "specs");
  return [{ value: "", label: emptyLabel }, ...specs.map((spec) => ({ value: spec.id, label: spec.title }))];
}

async function issueOptions(emptyLabel) {
  const issues = pick(await api("GET", "/api/issues"), "issues");
  return [{ value: "", label: emptyLabel }, ...issues.map((issue) => ({ value: issue.id, label: `${issue.id} ${issue.title}` }))];
}

/** `needs` is typed by hand, so a typo is named before anything is sent. */
function checkNeeds({ needs = [] }) {
  const wrong = needs.find((id) => !/^HUB-[1-9]\d*$/.test(id));
  if (wrong) throw problem(tr("issue.badNeed", { id: wrong }));
}

/** Fields shared by "New issue" and "Edit boundaries". */
const boundaryFields = (issue = {}, keepEmpty = false) => [
  { name: "owns", label: tr("issue.owns"), type: "lines", value: issue.owns, keepEmpty, half: true, hint: tr("issue.ownsHint") },
  { name: "reads", label: tr("issue.reads"), type: "lines", value: issue.reads, keepEmpty, half: true, hint: tr("issue.readsHint") },
  { name: "needs", label: tr("issue.needs"), type: "lines", value: issue.needs, keepEmpty, half: true, hint: tr("issue.needsHint") },
  { name: "fails", label: tr("issue.fails"), type: "lines", value: issue.fails, keepEmpty, half: true, hint: tr("issue.failsHint") },
  { name: "verifyCmd", label: tr("issue.verify"), type: "textarea", rows: 2, value: issue.verifyCmd, keepEmpty },
];

const newIssue = () => attempt(() => openOnce(async () => {
  const [specs, parents] = await Promise.all([specOptions(tr("option.noSpec")), issueOptions(tr("option.noParent"))]);
  const create = creation();
  formDialog({
    title: tr("action.newIssue"),
    submitLabel: tr("issue.create"),
    fields: [
      { name: "title", label: tr("field.title"), required: true },
      { name: "goal", label: tr("field.goal"), type: "textarea", rows: 2, required: true },
      { name: "specId", label: tr("field.spec"), type: "select", options: specs, half: true },
      { name: "parentId", label: tr("field.parent"), type: "select", options: parents, half: true },
      { name: "priority", label: tr("field.priority"), type: "select", options: PRIORITIES, value: "p2", half: true },
      { name: "assignee", label: tr("field.assignee"), half: true },
      ...boundaryFields(),
    ],
    onSubmit: async (values) => {
      checkNeeds(values);
      const issue = pick(await create("/api/issues", values), "issue");
      // Saved: a list that fails to load after this must not offer the same form again.
      toast(tr("issue.created", { id: issue.id }));
      go("board", issue.id);
    },
  });
}));

/* ---------- Router: #/<view>/<id> ---------- */

const TABS = ["specs", "board", "artifacts"];
const views = {};
const go = (view, id) => { location.hash = id ? `#/${view}/${seg(id)}` : `#/${view}`; };

function decode(part) {
  try { return decodeURIComponent(part); } catch { return undefined; }
}

function route() {
  const [, view, rawId] = location.hash.split("/");
  const active = TABS.includes(view) ? view : "specs";
  for (const name of TABS) {
    byId(`view-${name}`).hidden = name !== active;
    if (name !== active) views[name].hide?.();
    const tab = document.querySelector(`[data-tab="${name}"]`);
    if (name === active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  if (drawerState && drawerState.hash !== location.hash) closeDrawer({ navigated: true });
  attempt(() => views[active].show(rawId ? decode(rawId) : undefined));
}

/** A link to the address already shown fires no `hashchange`, yet pressing it should load what was missing before. */
function onLinkClick(event) {
  const link = event.target.closest('a[href^="#/"]');
  if (link?.getAttribute("href") === location.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey) route();
}

/** The fragment is the router's, so the skip link must not change it. */
function skipToContent(event) {
  event.preventDefault();
  byId("main").focus();
  byId("main").scrollIntoView({ block: "start" });
}

/* ---------- Live events ---------- */

const live = { lastSeq: 0, state: "reconnecting", retryMs: RETRY_MIN_MS, retryTimer: undefined, recent: [], leads: false };
const delayed = new Set(); // names of the reads that failed and wait for another try

function showLive() {
  const state = live.state === "live" && delayed.size ? "delayed" : live.state;
  redraw(byId("live"), state, () => {
    byId("live").dataset.state = state;
    setChildren(byId("live"), label("live", state));
  });
}

/**
 * Runs `read` after a change, at most once per `wait` ms however many changes arrive, and again when one arrives
 * during a run. A failed read is tried again. `soon` plans a run; `now` resolves after a run that began later than the call.
 */
function refresher(name, read, wait) {
  let timer, running;
  let again = false;
  let retrying = false;
  let retryMs = RETRY_MIN_MS;
  const plan = (ms) => { clearTimeout(timer); timer = setTimeout(start, ms); };
  const run = async () => {
    try {
      await read();
      retryMs = RETRY_MIN_MS;
      delayed.delete(name);
    } catch (error) {
      if (!(error instanceof HubProblem)) console.error(error); // a mistake in this page, not a failed request
      delayed.add(name);
      retrying = true;
      plan(retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    }
    showLive();
    running = undefined;
    if (again) plan(wait);
  };
  function start() {
    clearTimeout(timer);
    timer = undefined;
    again = retrying = false;
    running = run();
    return running;
  }
  return {
    soon() {
      if (running) again = true;
      else if (!timer || retrying) { retrying = false; plan(wait); }
    },
    async now() {
      if (running) await running;
      await (running ?? start());
    },
  };
}

function accept(event) {
  if (!(event?.seq > live.lastSeq)) return;
  live.lastSeq = event.seq;
  live.recent = [event, ...live.recent].slice(0, EVENT_KEEP);
  for (const view of Object.values(views)) view.onEvent(event);
}

/** Reads every event after the last one seen, page by page. */
async function catchUp() {
  for (;;) {
    const before = live.lastSeq;
    const page = pick(await api("GET", `/api/events?sinceSeq=${before}&limit=${EVENT_PAGE}`), "events");
    [...page].sort((a, b) => a.seq - b.seq).forEach(accept);
    if (page.length < EVENT_PAGE || live.lastSeq === before) return;
  }
}
const missed = refresher("events", catchUp, 0);

/** An event after a gap is not taken yet: that would move `lastSeq` past the missing ones. The read brings them all in order. */
function receive(event) {
  if (event.seq === live.lastSeq + 1) accept(event);
  else if (event.seq > live.lastSeq) missed.soon();
}

/* A browser allows six connections per server, and a stream holds one for as long as its tab is open. So one tab, the
 * holder of the lock, reads the stream and passes it on. The browser hands the lock to the next tab when that one closes. */
const SHARED_STREAM = "dotskills-hub-stream";
const channel = window.BroadcastChannel && navigator.locks ? new BroadcastChannel(SHARED_STREAM) : null;
const tell = (message) => { if (live.leads) channel?.postMessage(message); };

function setLive(state) {
  live.state = state;
  showLive();
  tell({ state, seq: live.lastSeq });
}

function onStreamMessage(message) {
  let event;
  try { event = JSON.parse(message.data); } catch { return; }
  receive(event);
  tell({ event });
}

function onChannelMessage({ data }) {
  if (data.joined) {
    if (!live.leads) return;
    tell({ state: live.state, seq: live.lastSeq });
    // A hidden tab's timers are slow, so a tab that just came into view does not wait for them.
    if (live.retryTimer) connect();
  } else if (data.event) receive(data.event);
  else if (!live.leads) {
    setLive(data.state);
    if (data.seq > live.lastSeq) missed.soon();
  }
}

function followStream() {
  if (!channel) return connect();
  channel.onmessage = onChannelMessage;
  const join = () => channel.postMessage({ joined: true });
  navigator.locks.request(SHARED_STREAM, () => {
    live.leads = true;
    connect();
    return new Promise(() => {}); // held until this tab closes
  }).catch(connect);
  missed.now();
  join();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) join(); });
}

async function connect() {
  clearTimeout(live.retryTimer);
  live.retryTimer = undefined;
  try {
    await catchUp();
  } catch {
    return retry();
  }
  const source = new EventSource(`/api/events/stream?sinceSeq=${live.lastSeq}`);
  source.onopen = () => { live.retryMs = RETRY_MIN_MS; setLive("live"); };
  source.onmessage = onStreamMessage;
  for (const kind of EVENT_KINDS) source.addEventListener(kind, onStreamMessage);
  // The built-in retry would reuse the old sinceSeq, so reconnect from the last event seen instead.
  source.onerror = () => { source.close(); retry(); };
}

function retry() {
  setLive("reconnecting");
  live.retryTimer = setTimeout(connect, live.retryMs);
  live.retryMs = Math.min(live.retryMs * 2, RETRY_MAX_MS);
}

/* ---------- Theme and shortcuts ---------- */

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  setMessage(byId("theme"), "aria-label", theme === "dark" ? tr("app.themeLight") : tr("app.themeDark"));
  try { localStorage.setItem("hub-theme", theme); } catch { /* storage can be disabled; the toggle still works */ }
}

function savedTheme() {
  try { return localStorage.getItem("hub-theme") === "dark" ? "dark" : "light"; } catch { return "light"; }
}

const toggleTheme = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

/** Voice input types letters, so the one-letter keys can be switched off. Escape and Tab always work. */
let singleKeys = true;
try { singleKeys = localStorage.getItem("hub-single-keys") !== "off"; } catch { /* storage can be disabled; the keys stay on */ }

function setSingleKeys(on) {
  singleKeys = on;
  try { localStorage.setItem("hub-single-keys", on ? "on" : "off"); } catch { /* the choice lasts until the page is closed */ }
}

const SHORTCUTS = [
  ["1", tr("tab.specs"), () => go("specs")],
  ["2", tr("tab.board"), () => go("board")],
  ["3", tr("tab.artifacts"), () => go("artifacts")],
  ["s", tr("action.newSpec"), () => views.specs.newSpec()],
  ["n", tr("action.newIssue"), newIssue],
  ["/", tr("shortcuts.search"), () => document.querySelector(".view:not([hidden]) input[type=search]")?.focus()],
  ["t", tr("shortcuts.theme"), toggleTheme],
  ["?", tr("shortcuts.help"), showHelp],
];

function showHelp() {
  openDialog({
    title: tr("shortcuts.title"),
    content: [
      h("dl.shortcuts", null, [...SHORTCUTS, ["Esc", tr("shortcuts.close")]].map(([key, text]) =>
        h("div", null, h("dt", null, h("kbd", null, key)), h("dd", null, text)))),
      h("label.toggle", null, h("input", { type: "checkbox", checked: singleKeys, onchange: (event) => setSingleKeys(event.target.checked) }), tr("shortcuts.single")),
    ],
  });
}

function onKeydown(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]")) return;
  if (event.key === "Escape") return closeDrawer();
  if (!singleKeys || event.target.closest("input, textarea, select, [contenteditable]")) return;
  const action = SHORTCUTS.find(([key]) => key === event.key)?.[2];
  if (action) {
    event.preventDefault();
    action();
  }
}

/* ---------- Language ---------- */

const languageSelect = byId("hub-lang-select");

async function changeLanguage() {
  await attempt(() => setLocale(languageSelect.value).catch(() => { throw problem(tr("error.language")); }));
  languageSelect.value = locale();
}

/* ---------- Boot ---------- */

const ctx = {
  HUMAN, h, setChildren, redraw, keepFocus, empty, retryButton, supersededPill, api, creation, pick, seg, go, attempt, toast, problem, errorText, errorLine, exclusive, copyText,
  buildForm, formDialog, openDialog, openOnce, openDrawer, closeDrawer, boundaryFields, checkNeeds, specOptions, issueOptions, newIssue,
  timeEl, formatBytes, statusLabel, statusBadge, refresher,
  recentEvents: () => live.recent,
};

// English is built in, so a language file that fails to load still leaves a working page.
await setLocale(resolveInitialLocale()).catch(() => {});
applyStaticI18n(document);
languageSelect.append(...LOCALES.map(([value, name]) => h("option", { value, lang: value }, name)));
languageSelect.value = locale();
languageSelect.addEventListener("change", changeLanguage);
window.addEventListener("hub:locale-changed", () => relabel(document));
setTheme(savedTheme());
views.specs = createSpecsView(byId("view-specs"), ctx);
views.board = createBoardView(byId("view-board"), ctx);
views.artifacts = createArtifactsView(byId("view-artifacts"), ctx);
byId("new-spec").addEventListener("click", views.specs.newSpec);
byId("new-issue").addEventListener("click", newIssue);
byId("guardrails").addEventListener("click", createGuardrails(ctx).open);
byId("theme").addEventListener("click", toggleTheme);
byId("help").addEventListener("click", showHelp);
document.addEventListener("keydown", onKeydown);
document.addEventListener("click", onLinkClick);
byId("drawer").addEventListener("keydown", wrapDrawerFocus);
coversPage.addEventListener("change", syncDrawer);
document.querySelector(".skip-link").addEventListener("click", skipToContent);
window.addEventListener("hashchange", route);
route();
followStream();
