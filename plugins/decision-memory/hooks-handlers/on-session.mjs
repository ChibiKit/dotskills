// 세션 시작과 압축 뒤: 결정 요약과 충돌을 싣고, "이미 넣은 것" 기록을 비워 다음 프롬프트에 결정이 다시 붙게 한다.
import fs from 'node:fs';
import { renderBrief } from '../lib/brief.mjs';
import { checkDecisions, renderConflicts } from '../lib/conflicts.mjs';
import { context, DM, hash, readState, removeOldStates, runHook, withStore, writeState } from '../lib/hook.mjs';

// project-journal 이 이미 같은 요약을 넣는 호스트에서는 설치기가 --journal <그 자리> 를 붙인다. 그 폴더가 있는 동안만 요약을 맡긴다.
const at = process.argv.indexOf('--journal');
const journal = at > 0 && fs.existsSync(process.argv[at + 1] ?? '');

await runHook(async ({ input, cwd, session }) => {
  const found = await withStore(cwd, store => ({
    brief: journal ? '' : renderBrief({
      pending: store.listPending(), decisions: store.recentDecisions(),
      corrections: store.enforcementRecords().filter(({ kind }) => kind === 'correction'), cwd, maxBytes: 2048, dmPath: DM,
    }),
    conflicts: renderConflicts(checkDecisions(store, cwd), { maxItems: 3, maxBytes: 400 }),
  }));
  if (session) {
    writeState(session, { ...readState(session), seen: found?.conflicts ? [hash(found.conflicts)] : [] });
    removeOldStates();
  }
  return found && context(input.hook_event_name ?? 'SessionStart', [found.brief.trim(), found.conflicts]);
});
