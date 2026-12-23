import fs from "node:fs";
import path from "node:path";

/** 플러그인이 되기 전에 손으로 등록한 한국어 Stop 훅만 뺀다. 같은 묶음의 다른 훅은 남긴다. */
export function removeLegacyStopHook({ home, dry }) {
  const settingsPath = path.join(home, ".claude", "settings.json");
  if (fs.existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      let removed = 0;
      if (Array.isArray(settings?.hooks?.Stop)) {
        const stop = settings.hooks.Stop.map(group => {
          if (!Array.isArray(group?.hooks)) return group;
          const hooks = group.hooks.filter(hook => {
            const old = typeof hook?.command === "string" && /^\s*node\s+(?:"[^"\r\n]*[\\/]korean-reply-guard\.js"|'[^'\r\n]*[\\/]korean-reply-guard\.js'|[^\s"';&|]+[\\/]korean-reply-guard\.js)\s*$/i.test(hook.command);
            if (old) removed++;
            return !old;
          });
          return hooks.length || group.hooks.length === 0 ? { ...group, hooks } : null;
        }).filter(Boolean);
        if (removed && !dry) {
          const backup = `${settingsPath}.bak-korean-reply`;
          if (!fs.existsSync(backup)) fs.copyFileSync(settingsPath, backup);
          settings.hooks.Stop = stop;
          fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
        }
      }
      console.log(`${dry ? "[예정] " : ""}settings.json 옛 한국어 Stop 훅 제거: ${removed}개`);
    } catch (error) { console.log(`settings.json 처리 건너뜀: ${error.message}`); }
  } else if (dry) console.log("[예정] settings.json 옛 한국어 Stop 훅 제거: 0개");
}
