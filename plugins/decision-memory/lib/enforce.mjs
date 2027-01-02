import fs from 'node:fs';
import path from 'node:path';
import { DmError } from './messages.mjs';
import { gitCommonDir, repoRoot } from './project.mjs';

export const enforceOptions = ['enforce', 'enforce-task', 'enforce-test', 'enforce-repo'];
const slash = value => value.replaceAll('\\', '/');
const deviceExtensions = new Set(['.mjs', '.cjs', '.js', '.ts', '.rs', '.ps1', '.sh', '.cmd', '.exe']);
const openStates = new Set(['spec', 'built', 'failed', 'stale']);

function regularFile(cwd, value, option) {
  if (!value?.trim()) throw new DmError('enforce.fileMissing', { option });
  const file = path.resolve(cwd, value);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new DmError('enforce.notRegular', { option });
  }
  return file;
}

function gitRoot(cwd) {
  return gitCommonDir(cwd) ? repoRoot(cwd) : null;
}

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function mentionsTest(command, relative, absolute, rust) {
  if (typeof command !== 'string') return false;
  const tokens = (command.match(/"[^"]*"|'[^']*'|[^\s"';&|<>()]+|[;&|<>()]/g) ?? [])
    .map(token => slash(token.replace(/^(["'])([\s\S]*)\1$/, '$2')));
  const filename = path.posix.basename(relative);
  const folder = path.posix.dirname(relative);
  return tokens.some((token, i) => {
    if (rust && tokens[i - 1] === '--test' && token === filename.slice(0, -3)) return true;
    const candidate = token.replace(/^\.\//, '');
    if (candidate === relative || candidate === absolute || candidate === filename) return true;
    return folder !== '.' && (candidate === folder || candidate === `${folder}/` || candidate.startsWith(`${folder}/*`));
  });
}

function taskRef(cwd, options) {
  const id = options['enforce-task'];
  const repo = options['enforce-repo'];
  const root = repo === undefined ? gitRoot(cwd) : repo.trim() && path.resolve(cwd, repo);
  if (!root) throw new DmError('enforce.noRepo');
  const file = regularFile(cwd, options['enforce-test'], 'enforce-test');
  const relative = slash(path.relative(root, file));
  const rust = /(?:^|\/)tests\/[^/]+\.rs$/.test(relative);
  if (!inside(root, file) || !inside(fs.realpathSync(root), fs.realpathSync(file))
      || !(rust || /\.test\.(?:mjs|js|ts|cjs)$/.test(relative))) {
    throw new DmError('enforce.testOutside');
  }
  let tasks;
  try {
    tasks = JSON.parse(fs.readFileSync(path.join(root, '.dualtrack', 'tasks.json'), 'utf8')).tasks;
  } catch {
    throw new DmError('enforce.ledger');
  }
  const task = tasks && Object.hasOwn(tasks, id) ? tasks[id] : null;
  if (!openStates.has(task?.state)) throw new DmError('enforce.taskClosed');
  if (![task.check, task.gate].some(command => mentionsTest(command, relative, slash(file), rust))) {
    throw new DmError('enforce.testUnused');
  }
  return `enforce-task:${slash(root)}#${id}#${slash(file)}`;
}

export function correctionRef(options, detail) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const direct = options.enforce !== undefined;
  const task = options['enforce-task'] !== undefined;
  if (direct === task) throw new DmError('enforce.exactlyOne');
  let link;
  if (task) {
    link = taskRef(cwd, options);
  } else {
    if (options['enforce-test'] !== undefined || options['enforce-repo'] !== undefined) {
      throw new DmError('enforce.needsTask');
    }
    if (options.enforce === 'doc') {
      link = `enforce-doc:${slash(regularFile(cwd, detail, 'enforce doc'))}`;
    } else if (options.enforce === 'none') {
      if (!detail?.trim()) throw new DmError('enforce.reason');
      link = `enforce-none:${detail.trim()}`;
    } else {
      const file = regularFile(cwd, options.enforce, 'enforce');
      const extension = path.extname(file).toLowerCase();
      const hook = !extension && ['hooks', '.githooks'].includes(path.basename(path.dirname(file)));
      if (!(deviceExtensions.has(extension) || path.basename(file) === 'hooks.json' || hook)) {
        throw new DmError('enforce.device');
      }
      link = `enforce:${slash(file)}`;
    }
  }
  return options.ref ? `${options.ref} ${link}` : link;
}
