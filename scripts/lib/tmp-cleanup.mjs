import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const pending = new Set();
const retryable = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
const delay = new Int32Array(new SharedArrayBuffer(4));
let handlersInstalled = false;

export function tempRoot() {
  const { DOTSKILLS_TEST_TMP, ACCEPT_TMP, CHECKLIST_TMP } = process.env;
  return path.resolve(DOTSKILLS_TEST_TMP || ACCEPT_TMP || CHECKLIST_TMP || os.tmpdir());
}

export function removeTempDir(dir) {
  if (!pending.delete(dir) || process.env.DOTSKILLS_KEEP_TMP === "1") return;
  const target = path.toNamespacedPath(dir);
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 5 || !retryable.has(error.code)) return;
      Atomics.wait(delay, 0, 0, 100);
    }
  }
}

function installHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.once("exit", () => {
    for (const dir of pending) removeTempDir(dir);
  });
  if (process.platform !== "win32") {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.once(signal, () => process.exit(128 + os.constants.signals[signal]));
    }
  }
}

export function createTempDir(prefix) {
  const root = tempRoot();
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, prefix));
  pending.add(dir);
  installHandlers();
  return dir;
}
