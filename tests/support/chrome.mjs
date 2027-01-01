// Chrome 을 의존성 없이 DevTools 프로토콜로 조종한다. 허브 화면 시험이 함께 쓴다.
// DOTSKILLS_CHROME: Chrome 실행 파일. DOTSKILLS_HUB_UI_SHOTS: 스크린샷을 남길 폴더(없으면 남기지 않는다).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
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

export async function openBrowser(url) {
  const profile = createTempDir("dotskills-hub-ui-");
  const child = spawn(findChrome(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  const port = await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0], "Chrome 시작", 20_000);
  // 포트 파일이 생긴 뒤에도 잠깐은 접속을 받지 않을 수 있다.
  const tabs = () => fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json(), () => []);
  const target = await until(async () => (await tabs()).find((item) => item.type === "page"), "Chrome 탭").catch((error) => { child.kill(); throw error; });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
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
  const send = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++calls, { resolve, reject }); socket.send(JSON.stringify({ id: calls, method, params })); });
  const evaluate = async (fn, ...args) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const resize = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  for (const domain of ["Page", "Runtime", "Log"]) await send(`${domain}.enable`);
  await resize(1440, 900);

  const see = (selector, text = "") => until(() => evaluate((s, t) => [...document.querySelectorAll(s)].some((el) => el.checkVisibility() && el.textContent.includes(t)), selector, text), `${selector} "${text}"`);
  /** 실제 마우스로 누른다. 다른 요소에 가려 있으면 실패한다. */
  async function click(selector, text = "") {
    await see(selector, text);
    const point = await evaluate((s, t) => {
      const el = [...document.querySelectorAll(s)].find((item) => item.checkVisibility() && item.textContent.includes(t));
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, covered: !(hit && (el.contains(hit) || hit.contains(el))) && (hit?.outerHTML.slice(0, 120) ?? "nothing") };
    }, selector, text);
    assert.equal(point.covered, false, `${selector} "${text}" 가 가려져 있다`);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 });
  }
  async function fill(selector, value) {
    await see(selector);
    await evaluate((s) => { const el = [...document.querySelectorAll(s)].find((item) => item.checkVisibility()); el.focus(); el.select(); }, selector);
    await send("Input.insertText", { text: value });
  }
  const key = async (name) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, text: type === "keyDown" && name.length === 1 ? name : undefined, windowsVirtualKeyCode: { Escape: 27, Tab: 9 }[name] }); };
  async function shot(name) {
    const dir = process.env.DOTSKILLS_HUB_UI_SHOTS;
    if (!dir) return;
    await sleep(300);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }
  async function close() {
    const exited = once(child, "exit");
    await send("Browser.close").catch(() => {});
    await Promise.race([exited, sleep(5000)]);
    if (child.exitCode === null) child.kill();
    removeTempDir(profile);
  }
  await send("Page.navigate", { url });
  return { send, evaluate, see, click, fill, key, shot, resize, close, errors };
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
