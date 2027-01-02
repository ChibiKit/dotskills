import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideText, wrapBlock, applyBlock } from '../lib/guide.mjs';
import { rejectDenied } from '../lib/backup.mjs';
import { DmError } from '../lib/messages.mjs';

const defaultCli = fileURLToPath(new URL('./dm.mjs', import.meta.url));

function parse(args) {
  const [command, ...rest] = args;
  const values = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    if (!['--agent', '--cli', '--file', '--cwd'].includes(key) || Object.hasOwn(values, key) || !rest[i + 1] || rest[i + 1].startsWith('--')) throw new DmError('guide.option');
    values[key] = rest[i + 1];
  }
  if (!['print', 'install', 'doctor'].includes(command) || (command !== 'install' && values['--file'])) throw new DmError('guide.command');
  return { command, values };
}

function safePath(value) {
  if (!value) throw new DmError('guide.noPath');
  rejectDenied(value);
  return path.resolve(value);
}

let command;
try {
  const parsed = parse(process.argv.slice(2));
  command = parsed.command;
  const v = parsed.values;
  const cli = v['--cli'] || (command === 'doctor' && process.env.DM_CLI) || defaultCli;
  const body = guideText({ agent: v['--agent'], cliPath: cli });
  if (command === 'print') {
    process.stdout.write(wrapBlock(body));
  } else if (command === 'install') {
    const target = safePath(v['--file']);
    if (fs.existsSync(target) && !fs.statSync(target).isFile()) throw new DmError('guide.notFile');
    const old = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    const result = applyBlock(old, body);
    const changed = result !== old;
    if (changed) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, result, 'utf8');
    }
    process.stdout.write(`${JSON.stringify({ changed, file: v['--file'] })}\n`);
  } else {
    const { resolveDbPath } = await import('../lib/store.mjs');
    const { resolveProject } = await import('../lib/project.mjs');
    const project = resolveProject({ cwd: v['--cwd'] });
    const db = resolveDbPath({ env: process.env, project });
    const resolvedCli = path.resolve(cli);
    if (!fs.existsSync(resolvedCli) || !fs.statSync(resolvedCli).isFile()) throw new DmError('guide.noCli');
    process.stdout.write(`${JSON.stringify({ ok: true, agent: v['--agent'], cli: resolvedCli, project, db, dbExists: fs.existsSync(db) })}\n`);
  }
} catch (error) {
  if (command === 'doctor' || process.argv[2] === 'doctor') process.stdout.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
  else process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
