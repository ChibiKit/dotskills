import fs from 'node:fs';
import { parseDecisions } from '../lib/import-md.mjs';
import { DmError, t } from '../lib/messages.mjs';

process.emitWarning = () => {};

// 사용:
//   dm-import.mjs --file <md> [--project <id>] [--scope <범위>] [--route <scope>=<project-id|@저장소경로>]... [--db <파일>] [--dry-run]
// 대상 프로젝트: 항목의 scope 가 --route 에 있으면 그 프로젝트, 아니면 --project, 그것도 없으면 작업 폴더의 git 저장소 식별자(없으면 default).
// 값이 @ 로 시작하면 그 저장소 경로에서 식별자를 계산한다(예: dotskills=@<저장소 경로>). --db 는 --route 와 함께 쓸 수 없다.
const ID = /^[A-Za-z0-9._-]+$/;
const validId = (value) => ID.test(value) && value !== '.' && value !== '..';

try {
  const args = process.argv.slice(2);
  const options = {};
  const routeArgs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--route' && args[i + 1] && !args[i + 1].startsWith('--')) routeArgs.push(args[++i]);
    else if (['--file', '--db', '--project', '--scope'].includes(arg) && args[i + 1] && !args[i + 1].startsWith('--')) options[arg.slice(2)] = args[++i];
    else throw new DmError('guide.option');
  }
  if (!options.file) throw new DmError('import.noFile');
  const { openStore, resolveDbPath, sanitizeRecord } = await import('../lib/store.mjs');
  const { resolveProject, projectId } = await import('../lib/project.mjs');
  if (options.db && routeArgs.length) throw new DmError('import.dbWithRoute');
  // DM_DB 는 모든 프로젝트를 한 파일로 보내므로 --route 의 분리를 조용히 무력화한다. 어느 쪽이 맞는지 추측해
  // 결정을 엉뚱한 DB 에 쓰는 것보다 거절하는 쪽이 안전하다(우선순위를 정하면 기록이 의도하지 않은 파일로 간다).
  if (routeArgs.length && process.env.DM_DB) throw new DmError('import.envWithRoute');
  const toId = (value) => {
    const id = value.startsWith('@') ? projectId(value.slice(1)) : value;
    if (!validId(id)) throw new DmError('store.project');
    return id;
  };
  const defaultProject = options.project !== undefined ? toId(options.project) : resolveProject({});
  if (!validId(defaultProject)) throw new DmError('store.project');
  const routes = new Map();
  for (const spec of routeArgs) {
    const at = spec.indexOf('=');
    if (at < 1 || at === spec.length - 1) throw new DmError('import.routeForm');
    const scope = spec.slice(0, at);
    if (routes.has(scope)) throw new DmError('import.routeTwice');
    routes.set(scope, toId(spec.slice(at + 1)));
  }
  const items = parseDecisions(fs.readFileSync(options.file, 'utf8'), { file: options.file, scope: options.scope });
  const result = { file: options.file, imported: 0, skipped: 0, rejected: 0 };

  const groups = new Map();   // project → items
  for (const item of items) {
    const project = routes.get(item.scope) ?? defaultProject;
    if (!groups.has(project)) groups.set(project, []);
    groups.get(project).push(item);
  }
  const dbOf = (project) => resolveDbPath({ env: process.env, db: options.db, project });
  result.targets = [...groups].map(([project, list]) => ({
    project, db: dbOf(project), count: list.length, scopes: [...new Set(list.map(i => i.scope))].sort(),
  }));

  if (options.dryRun) result.items = items;
  else {
    for (const [project, list] of groups) {
      const store = openStore(dbOf(project));
      try {
        const active = new Set(store.enforcementRecords().filter(item => item.kind === 'decision').map(item => item.text));
        for (const item of list) {
          try {
            const safeText = sanitizeRecord(item).data.text;
            if (active.has(safeText)) { result.skipped++; continue; }
            store.add('decision', { ...item, project });
            active.add(safeText);
            result.imported++;
          } catch (error) {
            if (error.code !== 'high-entropy') throw error;
            result.rejected++;
          }
        }
      } finally { store.close(); }
    }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`${t('cli.error', { message: error instanceof DmError ? error.message : t('import.failed') })}\n`);
  process.exitCode = 1;
}
