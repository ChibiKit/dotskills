// NODE_OPTIONS=--require 로 넣어, 뜨는 node 프로세스와 그것이 직접 띄우는 자식을 SPAWN_LOG 에 한 줄씩 적는다.
const fs = require("node:fs"), childProcess = require("node:child_process");
const log = (kind, name) => { try { fs.appendFileSync(process.env.SPAWN_LOG, `${kind}\t${name}\n`); } catch { /* 셀 수 없어도 훅은 그대로 돈다. */ } };
log("node", process.argv[1] ?? "");
for (const name of ["spawn", "spawnSync"]) {
  const real = childProcess[name];
  childProcess[name] = (file, ...rest) => { if (!/node(\.exe)?$/i.test(String(file))) log("other", [file, ...(Array.isArray(rest[0]) ? rest[0] : [])].join(" ")); return real(file, ...rest); };
}
require("node:module").syncBuiltinESMExports();
