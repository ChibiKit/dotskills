import fs from 'node:fs';
import { correctionRef, enforceOptions } from '../lib/enforce.mjs';
import { resolveLang, wantsHelp } from '../lib/locale.mjs';
import { DmError, t } from '../lib/messages.mjs';

const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  if (String(warning).includes('SQLite is an experimental feature')) return;
  return emitWarning.call(process, warning, ...args);
};

function parse(args) {
  const values = {};
  const positional = [];
  let enforceDetail;
  const valueOptions = new Set(['db', 'project', 'text', 'quote', 'scope', 'ref', 'agent', 'command', 'pid', 'notify', 'job', 'limit', 'kind', 'old', 'cwd', 'max-bytes', 'replaces', 'by', 'grade', ...enforceOptions]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { positional.push(...args.slice(i + 1)); break; }
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const key = arg.slice(2);
    if (Object.hasOwn(values, key)) throw new DmError('cli.duplicateOption', {}, { usage: true });
    if (key === 'all' || key === 'json') { values[key] = true; continue; }
    if (!valueOptions.has(key) || i + 1 >= args.length || args[i + 1].startsWith('--')) throw new DmError('cli.badOption', { option: arg }, { usage: true });
    values[key] = args[++i];
    if (key === 'enforce' && ['doc', 'none'].includes(values[key]) && i + 1 < args.length && !args[i + 1].startsWith('--')) {
      enforceDetail = args[++i];
    }
  }
  return { values, positional, enforceDetail };
}

if (wantsHelp(process.argv.slice(2))) {
  process.stdout.write(`${t('cli.usage')}\n`);
} else try {
  const { parseTarget, resolveDbPath, openStore, validateSearch } = await import('../lib/store.mjs');
  const { values: v, positional: p, enforceDetail } = parse(process.argv.slice(2));
  const command = p[0], lang = resolveLang();
  const correction = command === 'add' && p[1] === 'correction';
  const replaceable = correction || (command === 'add' && p[1] === 'decision');
  const options = {
    add: ['db', 'project', 'cwd', 'text', 'quote', 'scope', 'ref', 'agent', 'command', 'pid', 'notify', 'job', ...(replaceable ? ['replaces', 'grade'] : []), ...(correction ? enforceOptions : [])],
    search: ['db', 'project', 'cwd', 'limit', 'kind', 'all'],
    'list-pending': ['db', 'project', 'cwd'],
    show: ['db', 'project', 'cwd'],
    close: ['db', 'project', 'cwd'],
    supersede: ['db', 'project', 'cwd', 'old', 'by', 'text', 'quote', 'scope'],
    grade: ['db', 'project', 'cwd', 'scope'],
    check: ['db', 'project', 'cwd', 'json'],
    brief: ['db', 'project', 'cwd', 'max-bytes'],
    project: ['cwd'],
  };
  if (!Object.hasOwn(options, command) || Object.keys(v).some(key => !options[command].includes(key))) throw new DmError('cli.badCommand', { command: p.join(' ') || '-' }, { usage: true });
  const expected = { add: 2, search: 2, close: 2, grade: 3 }[command] ?? 1;
  if (command === 'show' ? p.length < 2 : p.length !== expected) throw new DmError('cli.badArguments', {}, { usage: true });
  const ref = correction ? correctionRef(v, enforceDetail) : v.ref;
  // 프로젝트 선택 규칙(모든 명령 공통): --project 명시 > 작업 폴더(--cwd, 없으면 process.cwd())의 git 저장소 식별자 > default.
  const { resolveProject, projectId } = await import('../lib/project.mjs');
  if (command === 'project') {
    process.stdout.write(`${projectId(v.cwd ?? process.cwd())}\n`);
    process.exit(0);
  }
  /** 기록 직후 한 번 보여 줄 확인거리: 겹치는 활성 결정과, 번호 없이 같은 일을 다루는 체크리스트 항목. */
  const followUp = async (store, { kind, id }) => {
    const similar = store.similarDecisions(v.text, { except: kind === 'decision' ? [id] : [] });
    const { relatedItems } = await import('../lib/conflicts.mjs');
    let checklist = [];
    try { checklist = kind === 'decision' ? relatedItems(v.text, v.cwd ?? process.cwd()) : []; } catch { /* 체크리스트를 못 읽어도 기록은 남았다. */ }
    const by = kind === 'decision' ? id : `${kind}:${id}`;
    return {
      ...(similar.length && { similar, hint: t('cli.similarHint', { by }) }),
      ...(checklist.length && { checklist }),
    };
  };
  const project = resolveProject({ project: v.project, cwd: v.cwd });
  const dbPath = resolveDbPath({ env: process.env, project, db: v.db });
  if (command === 'check') {
    if (fs.existsSync(dbPath)) {
      const { checkDecisions, missingDevices, renderConflicts } = await import('../lib/conflicts.mjs');
      const store = openStore(dbPath, { readOnly: true });
      try {
        const result = { ...checkDecisions(store, v.cwd ?? process.cwd(), { fresh: true }), missingDevices: missingDevices(store) };
        const devices = result.missingDevices.map(({ correction: id, file }) => t('check.missingFile', { id, file }));
        const text = [renderConflicts(result, { lang }), devices.length ? [t('check.missingHeading'), ...devices].join('\n') : ''].filter(Boolean).join('\n\n');
        if (v.json) process.stdout.write(`${JSON.stringify(result)}\n`);
        else if (text) process.stdout.write(`${text}\n`);
      } finally { store.close(); }
    } else if (v.json) process.stdout.write('{"conflicts":[],"invalid":[],"missingDevices":[]}\n');
  } else if (command === 'brief') {
    const maxBytes = v['max-bytes'] == null ? 2048 : Number(v['max-bytes']);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 200) throw new DmError('cli.maxBytes');
    if (fs.existsSync(dbPath)) {
      const { briefOf } = await import('../lib/brief.mjs');
      const store = openStore(dbPath, { readOnly: true });
      try {
        process.stdout.write(briefOf(store, { cwd: v.cwd, maxBytes, dmPath: process.argv[1], lang }));
      } finally { store.close(); }
    }
  } else {
    const readOnly = ['search', 'show', 'list-pending'].includes(command);
    // 종류를 적지 않은 번호는 결정과 정정을 모두 본다.
    const shown = command === 'show' ? p.slice(1).flatMap(value => {
      const target = parseTarget(value, t('label.shown'));
      return value.includes(':') ? [target] : [target, { ...target, kind: 'correction' }];
    }) : [];
    const searchOptions = { limit: v.limit, kind: v.kind, all: v.all };
    if (command === 'search') validateSearch(p[1], searchOptions);
    let output = [];
    if (!readOnly || fs.existsSync(dbPath)) {
      const store = openStore(dbPath, { readOnly });
      try {
        if (command === 'add') {
          const replaces = v.replaces === undefined ? undefined : parseTarget(v.replaces, '--replaces');
          output = store.add(p[1], { text: v.text, quote: v.quote, scope: v.scope, ref, source_agent: v.agent, project, command: v.command, pid: v.pid, notify: v.notify, job_id: v.job, replaces, grade: v.grade });
          if (replaceable) output = { ...output, ...await followUp(store, output) };
        }
        else if (command === 'grade') output = store.regrade(parseTarget(p[1], t('label.graded')), { grade: p[2], scope: v.scope });
        else if (command === 'search') output = store.search(p[1], searchOptions);
        else if (command === 'show') output = shown.map(store.find).filter(Boolean);
        else if (command === 'list-pending') output = store.listPending();
        else if (command === 'close') output = store.closePending(p[1]);
        else if (v.by !== undefined) {
          if (['text', 'quote', 'scope'].some(key => v[key] !== undefined)) throw new DmError('cli.byWithContent');
          output = store.link(parseTarget(v.old, '--old'), parseTarget(v.by, '--by'));
        } else output = store.supersede(parseTarget(v.old, '--old'), { text: v.text, quote: v.quote, scope: v.scope });
      } finally { store.close(); }
    }
    process.stdout.write(`${JSON.stringify(output)}\n`);
  }
} catch (error) {
  const known = error instanceof DmError;
  process.stderr.write(`${t('cli.error', { message: known ? error.message : t('cli.failed') })}\n`);
  if (known && error.usage) process.stderr.write(`\n${t('cli.usage')}\n`);
  process.exitCode = known && error.usage ? 2 : 1;
}
