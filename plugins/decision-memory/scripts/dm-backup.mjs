process.emitWarning = () => {};
const { backupDb, listBackups, resolveDest, restoreBackup, verifyBackup } = await import('../lib/backup.mjs');

function parse(args, values, switches) {
  const options = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (switches.includes(arg)) options[arg] = true;
    else if (values.includes(arg)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
      options[arg] = args[++i];
    } else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    else positional.push(arg);
  }
  return { options, positional };
}

const [command, ...args] = process.argv.slice(2);
let result;
let soft = command === 'run' && args.includes('--soft');
try {
  const { options, positional } = parse(args, ['--db', '--dest', '--keep', '--date', '--name', '--to'], ['--force', '--soft']);
  if (command === 'run') {
    if (!options['--db'] || positional.length) throw new Error('run requires --db');
    let now = new Date();
    if (options['--date']) {
      const date = options['--date'];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid date');
      const [year, month, day] = date.split('-').map(Number);
      now = new Date(year, month - 1, day, 12);
      if (now.getFullYear() !== year || now.getMonth() !== month - 1 || now.getDate() !== day) throw new Error('Invalid date');
    }
    result = backupDb({ dbPath: options['--db'], destDir: resolveDest({ dest: options['--dest'] }), keep: options['--keep'] === undefined ? 7 : Number(options['--keep']), now, force: !!options['--force'] });
  } else if (command === 'list') {
    if (!options['--dest'] || !options['--name'] || positional.length) throw new Error('list requires --dest and --name');
    result = listBackups(options['--dest'], options['--name']);
  } else if (command === 'verify') {
    if (positional.length !== 1) throw new Error('verify requires a backup file');
    result = verifyBackup(positional[0]);
  } else if (command === 'restore') {
    if (positional.length !== 1 || !options['--to']) throw new Error('restore requires a backup file and --to');
    result = restoreBackup({ file: positional[0], dbPath: options['--to'], force: !!options['--force'] });
  } else throw new Error('Unknown command');
} catch (error) {
  result = { ok: false, error: String(error.message || error) };
}
process.stdout.write(`${JSON.stringify(result)}\n`);
if (result.ok === false && !soft) process.exitCode = 1;
