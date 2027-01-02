// Chrome 을 의존성 없이 DevTools 프로토콜로 조종한다. 허브 화면 시험이 함께 쓴다.
// DOTSKILLS_CHROME: Chrome 실행 파일. DOTSKILLS_HUB_UI_SHOTS: 스크린샷을 남길 폴더(없으면 남기지 않는다).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { execFile, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { createTempDir, removeTempDir } from "../../scripts/lib/tmp-cleanup.mjs";

export function findChrome() {
  const { DOTSKILLS_CHROME, ProgramFiles, LOCALAPPDATA } = process.env;
  if (DOTSKILLS_CHROME) return DOTSKILLS_CHROME;
  const windows = [ProgramFiles, process.env["ProgramFiles(x86)"], LOCALAPPDATA].filter(Boolean).map((root) => path.join(root, "Google", "Chrome", "Application", "chrome.exe"));
  return [...windows, "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((file) => fs.existsSync(file));
}

export async function until(check, label, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(`시간 초과: ${label}`);
    await sleep(40);
  }
}

/** 운영체제가 준 빈 포트라도 6000, 6665 같은 번호는 fetch 와 Chrome 이 접속을 거부한다. */
export const isBlockedPort = (port) => fetch(`http://127.0.0.1:${port}/json`).then(() => false, (error) => error.cause?.message === "bad port");

/** 본체가 알려 주는 GPU·렌더러·유틸리티 프로세스의 번호. `ms` 안에 답하지 않으면 빈 목록이다. */
async function helperPids(port, ms) {
  const signal = AbortSignal.timeout(ms);
  let socket;
  try {
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal })).json();
    socket = new WebSocket(webSocketDebuggerUrl);
    await once(socket, "open", { signal });
    socket.send(JSON.stringify({ id: 1, method: "SystemInfo.getProcessInfo" }));
    const [{ data }] = await once(socket, "message", { signal });
    return JSON.parse(data).result.processInfo.filter(({ type }) => type !== "browser").map(({ id }) => id);
  } catch { return []; } finally { socket?.close(); }
}

/**
 * Windows 에서는 본체만 끝내면 나머지 프로세스가 몇 초 더 살아 프로필을 쥔다. 본체에게 물어 둔 번호로 함께 끝낸다.
 * taskkill /T 는 바쁜 PC 에서 5~10초 걸리기도 해서 번호를 얻지 못했을 때만 쓴다. 도중에 끊으면 남은 프로세스가 프로필을 쥐므로 넉넉히 기다린다.
 */
async function killTree(child, pids) {
  if (process.platform === "win32") {
    if (!pids.length) await new Promise((done) => execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { timeout: TASKKILL_MS, windowsHide: true }, done));
    for (const pid of pids) try { process.kill(pid); } catch { /* 이미 끝났다 */ }
  }
  child.kill("SIGKILL");
}

/** 끝난 프로세스의 파일 잠금은 조금 늦게 풀리고, 바쁜 PC 에서는 몇 초 걸린다. 지워지면 바로 돌아오고, 10초까지 다시 지운다. 그래도 남으면 removeTempDir 가 0.5초 더 해 본다. */
async function removeProfile(profile) {
  const end = Date.now() + REMOVE_MS;
  for (let wait = 25; process.env.DOTSKILLS_KEEP_TMP !== "1"; wait = Math.min(wait * 2, 200)) {
    try { await fs.promises.rm(profile, { recursive: true, force: true }); break; } catch (error) {
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code) || Date.now() + wait > end) break;
    }
    await sleep(wait);
  }
  removeTempDir(profile);
}

/** Browser.close 뒤 Chrome 이 스스로 끝나기를 기다리는 시간과, 강제로 끝낸 뒤 기다리는 시간. 더하면 8초다. */
export const CLOSE_GRACE_MS = 3000, KILL_WAIT_MS = 5000;
/** 느린 정리의 몫: taskkill 을 기다리는 시간, 프로필을 다시 지우는 시간. */
export const TASKKILL_MS = 15_000, REMOVE_MS = 10_000;
/** 가장 느린 닫기의 상한. 0.5초는 removeTempDir 가 더 해 보는 시간이다. 도우미 번호는 CLOSE_GRACE_MS 안에 묻는다. */
export const SLOW_CLOSE_MS = CLOSE_GRACE_MS + TASKKILL_MS + KILL_WAIT_MS + REMOVE_MS + 500;

/** 끝내 달라고 했는지와 상관없이 정해진 시간 안에 프로세스를 끝내고 프로필을 지운다. steps 는 시험이 가짜 시계를 넣을 때만 준다. */
export async function dispose({ child, port, scratch }, profile, graceMs = 0, steps = {}) {
  const { wait, askHelpers, kill, remove } = { wait: (ms) => sleep(ms, undefined, { ref: false }), askHelpers: helperPids, kill: killTree, remove: removeProfile, ...steps };
  const running = child?.pid && child.exitCode === null && child.signalCode === null;
  try {
    if (!running) return;
    const exited = once(child, "exit");
    const helpers = port && graceMs ? askHelpers(port, graceMs) : []; // 기다리는 동안 물어 둔다
    const within = (ms) => Promise.race([exited, wait(ms)]);
    await within(graceMs);
    if (child.exitCode !== null || child.signalCode !== null) return;
    await kill(child, await helpers);
    await within(KILL_WAIT_MS);
  } finally {
    try { await remove(profile); } finally {
      if (scratch) await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

/** 시작하지 못하면 자식 프로세스와 프로필을 치우고 원래 오류를 던진다. 거부되는 포트를 받았으면 다시 띄운다. */
// 파일 안에서 동시에 뜨는 브라우저 수를 제한한다. 여러 탭은 같은 브라우저를 쓴다.
const maxBrowsers = Number(process.env.DOTSKILLS_TEST_BROWSERS);
const limit = Number.isSafeInteger(maxBrowsers) && maxBrowsers > 0 ? maxBrowsers : 2;
const waiting = [];
let running = 0;

export async function openBrowser(url) {
  if (running >= limit) await new Promise(resolve => waiting.push(resolve));
  else running++;
  const release = () => {
    if (waiting.length) waiting.shift()();
    else running--;
  };
  try {
    const page = await launch(url);
    const close = page.close;
    let closing;
    page.close = () => closing ??= close().finally(release);
    return page;
  } catch (error) {
    release();
    throw error;
  }
}

async function launch(url) {
  const profile = createTempDir("dotskills-hub-ui-");
  const started = {};
  try {
    return await start(url, profile, started);
  } catch (error) {
    await dispose(started, profile);
    if (started.blocked) return launch(url);
    if (started.stderr) error.message += "\n" + started.stderr;
    throw error;
  }
}

async function start(url, profile, started) {
  const env = { ...process.env };
  if (process.platform === "linux") {
    // Chromium adds a 45-byte SingletonSocket suffix to TMPDIR (107 bytes usable).
    const prefix = path.join(profile, "c-");
    started.scratch = fs.mkdtempSync(Buffer.byteLength(prefix) + 6 <= 62 ? prefix : "/tmp/c-");
    env.TMPDIR = env.TMP = env.TEMP = started.scratch;
  }
  if (process.platform === "win32") {
    // 홈에 AppData\Local 이 없으면 Chrome 은 기본 프로필 자리를 몰라 원격 디버깅을 거부하고, 끝나지도 않는다.
    // 홈을 임시 폴더로 돌려 시험해도 뜨도록 Chrome 에게만 빠짐없는 홈을 준다.
    const home = path.join(profile, "home");
    fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
    for (const key of Object.keys(env)) if (key.toUpperCase() === "USERPROFILE") delete env[key];
    env.USERPROFILE = home;
  }
  const child = spawn(findChrome(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1440,900", "about:blank"], { env, stdio: ["ignore", "ignore", "pipe"] });
  started.stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { started.stderr = (started.stderr + chunk).slice(-2048); });
  started.child = child;
  let failure;
  child.once("error", (error) => { failure = error; });
  child.once("exit", (code) => { failure ??= new Error(`Chrome 이 시작하지 못하고 끝났다 (종료 코드 ${code})`); });
  const portFile = path.join(profile, "DevToolsActivePort");
  const port = await until(() => {
    if (failure) throw failure;
    // 이 말을 하고도 끝나지 않는다. 20초를 기다리지 않고 까닭을 알린다.
    if (/DevTools remote debugging requires/.test(started.stderr)) throw new Error("Chrome 이 원격 디버깅을 거부했다");
    return fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0];
  }, "Chrome 시작", 20_000);
  started.port = port;
  started.blocked = await isBlockedPort(port);
  assert.ok(!started.blocked, `접속할 수 없는 포트 ${port}`);
  // 포트 파일이 생긴 뒤에도 잠깐은 접속을 받지 않을 수 있다.
  const tabs = () => fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json(), () => []);
  const target = await until(async () => (await tabs()).find((item) => item.type === "page"), "Chrome 탭");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open", { signal: AbortSignal.timeout(20_000) });
  const pending = new Map();
  const errors = [];
  let calls = 0;
  socket.addEventListener("message", ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (id) { const { resolve, reject } = pending.get(id); pending.delete(id); return error ? reject(new Error(error.message)) : resolve(result); }
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && params.type === "error") errors.push(params.args.map((arg) => arg.value ?? arg.description).join(" "));
    if (method === "Log.entryAdded" && params.entry.level === "error") errors.push(`${params.entry.text} ${params.entry.url ?? ""}`);
  });
  // Chrome 이 먼저 끝나면 답은 오지 않는다. 기다리던 요청을 모두 실패로 끝내야 정리가 멈추지 않는다.
  socket.addEventListener("close", () => { for (const { reject } of pending.values()) reject(new Error("Chrome 연결이 끊겼다")); pending.clear(); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { if (socket.readyState !== WebSocket.OPEN) return reject(new Error("Chrome 연결이 끊겼다")); pending.set(++calls, { resolve, reject }); socket.send(JSON.stringify({ id: calls, method, params })); });
  const evaluate = async (fn, ...args) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const resize = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  for (const domain of ["Page", "Runtime", "Log"]) await send(`${domain}.enable`);
  await resize(1440, 900);

  let connected = false;
  async function see(selector, text = "") {
    const startup = !connected && selector === "#live" && text === "Live";
    const since = Date.now();
    let state;
    try {
      const visible = await until(async () => {
        state = await evaluate((s, t) => {
          const elements = [...document.querySelectorAll(s)].filter(el => el.checkVisibility());
          return elements.some(el => el.textContent.includes(t)) || elements[0]?.textContent.slice(0, 100) || null;
        }, selector, text);
        return state === true;
      }, selector + " " + text, startup ? 30_000 : 8000);
      if (startup) connected = true;
      return visible;
    } catch (error) {
      if (startup) error.message += " (" + (Date.now() - since) + " ms, #live=" + state + ", " + errors.slice(-3).join(", ") + ")";
      throw error;
    }
  }
  /** 실제 마우스로 누른다. 다른 요소에 가려 있으면 실패한다. 자리를 잰 뒤 실시간 갱신이 요소를 옮겨 눌리지 않았으면 다시 누른다. */
  async function click(selector, text = "", tries = 5) {
    await see(selector, text);
    const point = await evaluate((s, t) => {
      const el = [...document.querySelectorAll(s)].find((item) => item.checkVisibility() && item.textContent.includes(t));
      window.__clicked = false;
      // 누르기 직전에 다시 그려진 같은 요소가 눌려도 눌린 것이다.
      addEventListener("click", ({ target }) => { window.__clicked = Boolean(target.closest(s)?.textContent.includes(t)); }, { once: true, capture: true });
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, covered: !(hit && (el.contains(hit) || hit.contains(el))) && (hit?.outerHTML.slice(0, 120) ?? "nothing") };
    }, selector, text);
    assert.equal(point.covered, false, `${selector} "${text}" 가 가려져 있다`);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 });
    if (await evaluate(() => window.__clicked)) return;
    assert.ok(tries > 1, `${selector} "${text}" 가 눌리지 않는다`);
    await click(selector, text, tries - 1);
  }
  async function fill(selector, value) {
    await see(selector);
    await evaluate((s) => { const el = [...document.querySelectorAll(s)].find((item) => item.checkVisibility()); el.focus(); el.select(); }, selector);
    await send("Input.insertText", { text: value });
  }
  const key = async (name, { shift = false } = {}, modifiers = shift ? 8 : 0) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, text: type !== "keyDown" ? undefined : name === "Enter" ? "\r" : name.length === 1 ? name : undefined, windowsVirtualKeyCode: { Escape: 27, Tab: 9, Enter: 13 }[name], modifiers }); };
  async function shot(name) {
    const dir = process.env.DOTSKILLS_HUB_UI_SHOTS;
    if (!dir) return;
    await sleep(300);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }
  async function close() {
    send("Browser.close").catch(() => {}); // 답을 기다리지 않는다. 오지 않을 수 있다.
    try { await dispose(started, profile, CLOSE_GRACE_MS); } finally { socket.close(); }
  }
  await send("Page.navigate", { url });
  return { send, evaluate, see, click, fill, key, shot, resize, close, errors, pid: child.pid };
}

/** 화면 밖으로 나간 요소, 잘린 글자, 서로 겹친 형제를 모은다. */
export function layoutProblems() {
  const problems = [];
  const name = (el) => `${el.tagName.toLowerCase()}.${el.className} "${el.textContent.slice(0, 30)}"`;
  if (document.documentElement.scrollWidth > innerWidth) problems.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${innerWidth}`);
  const scope = document.querySelector("dialog[open]") ?? document.body;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (/^(undefined|null|false|NaN|\[object Object\])$/.test(walker.currentNode.data.trim())) problems.push(`leaked value: ${walker.currentNode.data}`);
  for (const el of scope.querySelectorAll("*")) {
    if (!el.checkVisibility() || el.closest("svg, option")) continue;
    if (el.matches("input:not([type=file]), textarea") && el.value && el.clientHeight && (el.scrollWidth > el.clientWidth + 1 || (el.closest(".editor") && el.scrollHeight > el.clientHeight + 1))) problems.push(`clipped field: ${el.value.slice(0, 40)}`);
    const style = getComputedStyle(el);
    if (/^(BUTTON|A|H1|H2|H3|P|SPAN)$/.test(el.tagName) && style.display !== "inline" && style.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 1) problems.push(`clipped: ${name(el)}`);
    if (!/flex|grid/.test(style.display)) continue;
    const boxes = [...el.children].filter((child) => child.checkVisibility() && !/absolute|fixed|sticky/.test(getComputedStyle(child).position)).map((child) => [child, child.getBoundingClientRect()]).filter(([, box]) => box.width && box.height);
    boxes.forEach(([a, p], i) => boxes.slice(i + 1).forEach(([b, q]) => {
      if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) problems.push(`overlap: ${name(a)} / ${name(b)}`);
    }));
  }
  return problems;
}
