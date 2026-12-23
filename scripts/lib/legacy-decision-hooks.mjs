/**
 * legacy-decision-hooks — 결정 훅이 decision-memory 로 옮겨 오기 전의 사본이 남아 있으면 그 사본의 결정 기능만 멈춘다.
 *
 * 옛 session-workflow 와 옛 korean-reply 는 결정 블록·읽기 관문·Stop 검사를 스스로 돌렸다. 함께 두면 모두 두 번씩 돈다.
 * 두 플러그인의 다른 기능은 써야 하므로 폴더는 두고, 결정 파일 셋만 아무 일도 하지 않는 같은 이름의 함수로 바꾼다.
 * 원본은 <DOTSKILLS_HOME>/state/disabled/<시각>/ 에 남긴다.
 */
import fs from "node:fs";
import path from "node:path";
import { dotskillsHome } from "../dotskills-config.mjs";
import { codexHomes, uniqueDirs } from "./codex-homes.mjs";
import { hostSkillRoots } from "./registry.mjs";

const NAMES = ["session-workflow", "korean-reply"];
const FILES = ["decisions.mjs", "decision-stop.mjs", "read-gate-hook.mjs"];
const MARK = "// dotskills: 이 기능은 decision-memory 가 맡는다.";
const childrenOf = (dir) => { try { return fs.readdirSync(dir).map((name) => path.join(dir, name)); } catch { return []; } };

function copies({ home, env, hosts }) {
  const roots = hostSkillRoots({ home, env });
  const skills = hosts.flatMap((host) => roots[host] ?? []);
  const caches = hosts.includes("codex") ? codexHomes({ home, env }).map((dir) => path.join(dir, "plugins", "cache", "dotskills")) : [];
  const bundled = hosts.includes("opencode") ? [path.join(dotskillsHome({ home, env }), "opencode")] : [];
  return uniqueDirs(NAMES.flatMap((name) => [...[...skills, ...bundled].map((dir) => path.join(dir, name)), ...caches.flatMap((dir) => childrenOf(path.join(dir, name)))]).filter((dir) => fs.existsSync(path.join(dir, "lib"))));
}

/** 내보내는 이름마다 빈 글을 돌려주는 함수. 부르는 쪽은 모두 빈 글을 "할 말 없음"으로 읽는다. */
function stubOf(text) {
  const names = [...text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/gm)].map(([, name]) => name);
  return `${MARK}\n${names.map((name) => `export const ${name} = () => "";\n`).join("")}`;
}

export function retireLegacyDecisionHooks({ home, env, hosts, dry = false }) {
  const notes = [], backup = path.join(dotskillsHome({ home, env }), "state", "disabled", new Date().toISOString().replace(/[:.]/g, "-"));
  let ok = true;
  for (const [index, dir] of copies({ home, env, hosts }).entries()) {
    const changed = [];
    for (const name of FILES) {
      const file = path.join(dir, "lib", name);
      try {
        const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : MARK;
        if (text.startsWith(MARK)) continue;
        changed.push(name);
        if (dry) continue;
        const { atime, mtime } = fs.statSync(file), kept = path.join(backup, `${index}-${path.basename(dir)}`, name);
        fs.mkdirSync(path.dirname(kept), { recursive: true });
        fs.copyFileSync(file, kept);
        fs.writeFileSync(file, stubOf(text));
        // 고친 시각을 되돌려 두어야 다음 설치가 "로컬이 더 새것"으로 보고 멈추지 않는다.
        fs.utimesSync(file, atime, mtime);
      } catch (error) { ok = false; notes.push(`오류: 옛 결정 훅을 멈추지 못했습니다(${file}): ${error.message}`); }
    }
    if (changed.length) notes.push(`옛 결정 훅 멈춤(원본은 ${backup}): ${dir} — ${changed.join(", ")}`);
  }
  return { ok, notes };
}
