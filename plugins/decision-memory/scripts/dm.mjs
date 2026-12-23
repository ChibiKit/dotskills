import fs from 'node:fs';
import { correctionRef, enforceOptions } from '../lib/enforce.mjs';

const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  if (String(warning).includes('SQLite is an experimental feature')) return;
  return emitWarning.call(process, warning, ...args);
};

function parse(args) {
  const values = {};
  const positional = [];
  let enforceDetail;
  const valueOptions = new Set(['db', 'project', 'text', 'quote', 'scope', 'ref', 'agent', 'command', 'pid', 'notify', 'job', 'limit', 'kind', 'old', 'cwd', 'max-bytes', ...enforceOptions]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const key = arg.slice(2);
    if (Object.hasOwn(values, key)) throw new Error('같은 옵션을 여러 번 지정할 수 없습니다.');
    if (key === 'all') { values[key] = true; continue; }
    if (!valueOptions.has(key) || i + 1 >= args.length || args[i + 1].startsWith('--')) throw new Error('옵션 또는 옵션 값이 올바르지 않습니다.');
    values[key] = args[++i];
    if (key === 'enforce' && ['doc', 'none'].includes(values[key]) && i + 1 < args.length && !args[i + 1].startsWith('--')) {
      enforceDetail = args[++i];
    }
  }
  return { values, positional, enforceDetail };
}

try {
  const { resolveDbPath, openStore, validateSearch } = await import('../lib/store.mjs');
  const { values: v, positional: p, enforceDetail } = parse(process.argv.slice(2));
  const command = p[0];
  const correction = command === 'add' && p[1] === 'correction';
  const options = {
    add: ['db', 'project', 'cwd', 'text', 'quote', 'scope', 'ref', 'agent', 'command', 'pid', 'notify', 'job', ...(correction ? enforceOptions : [])],
    search: ['db', 'project', 'cwd', 'limit', 'kind', 'all'],
    'list-pending': ['db', 'project', 'cwd'],
    close: ['db', 'project', 'cwd'],
    supersede: ['db', 'project', 'cwd', 'old', 'text', 'quote', 'scope'],
    brief: ['db', 'project', 'cwd', 'max-bytes'],
    project: ['cwd'],
  };
  if (!Object.hasOwn(options, command) || Object.keys(v).some(key => !options[command].includes(key))) throw new Error('명령 또는 옵션이 올바르지 않습니다.');
  const expected = ['add', 'search', 'close'].includes(command) ? 2 : 1;
  if (p.length !== expected) throw new Error('명령의 인자가 올바르지 않습니다.');
  const ref = correction ? correctionRef(v, enforceDetail) : v.ref;
  // 프로젝트 선택 규칙(모든 명령 공통): --project 명시 > 작업 폴더(--cwd, 없으면 process.cwd())의 git 저장소 식별자 > default.
  const { resolveProject, projectId } = await import('../lib/project.mjs');
  if (command === 'project') {
    process.stdout.write(`${projectId(v.cwd ?? process.cwd())}\n`);
    process.exit(0);
  }
  const project = resolveProject({ project: v.project, cwd: v.cwd });
  const dbPath = resolveDbPath({ env: process.env, project, db: v.db });
  if (command === 'brief') {
    const maxBytes = v['max-bytes'] == null ? 2048 : Number(v['max-bytes']);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 200) throw new Error('max-bytes must be an integer of at least 200');
    if (fs.existsSync(dbPath)) {
      const { renderBrief } = await import('../lib/brief.mjs');
      const store = openStore(dbPath, { readOnly: true });
      try {
        const corrections = store.enforcementRecords().filter(row => row.kind === 'correction');
        process.stdout.write(renderBrief({
          pending: store.listPending(), decisions: store.recentDecisions(), corrections,
          cwd: v.cwd, maxBytes, dmPath: process.argv[1],
        }));
      } finally { store.close(); }
    }
  } else {
    const readOnly = command === 'search' || command === 'list-pending';
    const searchOptions = { limit: v.limit, kind: v.kind, all: v.all };
    if (command === 'search') validateSearch(p[1], searchOptions);
    let output = [];
    if (!readOnly || fs.existsSync(dbPath)) {
      const store = openStore(dbPath, { readOnly });
      try {
        if (command === 'add') output = store.add(p[1], { text: v.text, quote: v.quote, scope: v.scope, ref, source_agent: v.agent, project, command: v.command, pid: v.pid, notify: v.notify, job_id: v.job });
        else if (command === 'search') output = store.search(p[1], searchOptions);
        else if (command === 'list-pending') output = store.listPending();
        else if (command === 'close') output = store.closePending(p[1]);
        else output = store.supersede(v.old, { text: v.text, quote: v.quote, scope: v.scope });
      } finally { store.close(); }
    }
    process.stdout.write(`${JSON.stringify(output)}\n`);
  }
} catch (error) {
  const message = /[가-힣]/.test(error?.message ?? '') ? error.message : '명령을 처리하지 못했습니다.';
  process.stderr.write(`오류: ${message}\n`);
  process.exitCode = 1;
}
