import fs from 'node:fs';
import path from 'node:path';
import { gitCommonDir } from './project.mjs';

export const enforceOptions = ['enforce', 'enforce-task', 'enforce-test', 'enforce-repo'];
const slash = value => value.replaceAll('\\', '/');
const deviceExtensions = new Set(['.mjs', '.cjs', '.js', '.ts', '.rs', '.ps1', '.sh', '.cmd', '.exe']);
const openStates = new Set(['spec', 'built', 'failed', 'stale']);

function regularFile(cwd, value, option) {
  if (!value?.trim()) throw new Error(`--${option}에 파일을 지정해 주세요.`);
  const file = path.resolve(cwd, value);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`--${option}에는 존재하는 일반 파일을 지정해 주세요.`);
  }
  return file;
}

function gitRoot(cwd) {
  if (!gitCommonDir(cwd)) return null;
  let dir = cwd;
  while (!fs.existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return dir;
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
  if (!root) throw new Error('--enforce-task의 저장소를 찾을 수 없습니다. --enforce-repo를 지정해 주세요.');
  const file = regularFile(cwd, options['enforce-test'], 'enforce-test');
  const relative = slash(path.relative(root, file));
  const rust = /(?:^|\/)tests\/[^/]+\.rs$/.test(relative);
  if (!inside(root, file) || !inside(fs.realpathSync(root), fs.realpathSync(file))
      || !(rust || /\.test\.(?:mjs|js|ts|cjs)$/.test(relative))) {
    throw new Error('--enforce-test에는 저장소 안의 시험 파일을 지정해 주세요.');
  }
  let tasks;
  try {
    tasks = JSON.parse(fs.readFileSync(path.join(root, '.dualtrack', 'tasks.json'), 'utf8')).tasks;
  } catch {
    throw new Error('--enforce-task의 과제 원장을 읽을 수 없습니다.');
  }
  const task = tasks && Object.hasOwn(tasks, id) ? tasks[id] : null;
  if (!openStates.has(task?.state)) throw new Error('--enforce-task에는 열린 과제를 지정해 주세요.');
  if (![task.check, task.gate].some(command => mentionsTest(command, relative, slash(file), rust))) {
    throw new Error('--enforce-test 파일을 과제의 check 또는 gate에서 찾을 수 없습니다.');
  }
  return `enforce-task:${slash(root)}#${id}#${slash(file)}`;
}

export function correctionRef(options, detail) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const direct = options.enforce !== undefined;
  const task = options['enforce-task'] !== undefined;
  if (direct === task) throw new Error('--enforce와 --enforce-task 중 하나만 지정해 주세요.');
  let link;
  if (task) {
    link = taskRef(cwd, options);
  } else {
    if (options['enforce-test'] !== undefined || options['enforce-repo'] !== undefined) {
      throw new Error('--enforce-test와 --enforce-repo는 --enforce-task와 함께 지정해 주세요.');
    }
    if (options.enforce === 'doc') {
      link = `enforce-doc:${slash(regularFile(cwd, detail, 'enforce doc'))}`;
    } else if (options.enforce === 'none') {
      if (!detail?.trim()) throw new Error('--enforce none에 사유를 지정해 주세요.');
      link = `enforce-none:${detail.trim()}`;
    } else {
      const file = regularFile(cwd, options.enforce, 'enforce');
      const extension = path.extname(file).toLowerCase();
      const hook = !extension && ['hooks', '.githooks'].includes(path.basename(path.dirname(file)));
      if (!(deviceExtensions.has(extension) || path.basename(file) === 'hooks.json' || hook)) {
        throw new Error('--enforce에 지정한 파일은 장치 파일 형식이어야 합니다.');
      }
      link = `enforce:${slash(file)}`;
    }
  }
  return options.ref ? `${options.ref} ${link}` : link;
}
