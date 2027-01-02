process.emitWarning = () => {};
const { backupDb, listBackups, resolveDest, restoreBackup, verifyBackup } = await import('../lib/backup.mjs');
const { DmError } = await import('../lib/messages.mjs');

function parse(args, values, switches) {
  const options = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (switches.includes(arg)) options[arg] = true;
    else if (values.includes(arg)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new DmError('backup.missingValue', { option: arg });
      options[arg] = args[++i];
    } else if (arg.startsWith('--')) throw new DmError('backup.unknownOption', { option: arg });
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
    if (!options['--db'] || positional.length) throw new DmError('backup.runUsage');
    let now = new Date();
    if (options['--date']) {
      const date = options['--date'];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DmError('backup.date');
      const [year, month, day] = date.split('-').map(Number);
      now = new Date(year, month - 1, day, 12);
      if (now.getFullYear() !== year || now.getMonth() !== month - 1 || now.getDate() !== day) throw new DmError('backup.date');
    }
    result = backupDb({ dbPath: options['--db'], destDir: resolveDest({ dest: options['--dest'] }), keep: options['--keep'] === undefined ? 7 : Number(options['--keep']), now, force: !!options['--force'] });
  } else if (command === 'list') {
    if (!options['--dest'] || !options['--name'] || positional.length) throw new DmError('backup.listUsage');
    result = listBackups(options['--dest'], options['--name']);
  } else if (command === 'verify') {
    if (positional.length !== 1) throw new DmError('backup.verifyUsage');
    result = verifyBackup(positional[0]);
  } else if (command === 'restore') {
    if (positional.length !== 1 || !options['--to']) throw new DmError('backup.restoreUsage');
    result = restoreBackup({ file: positional[0], dbPath: options['--to'], force: !!options['--force'] });
  } else throw new DmError('backup.unknownCommand');
} catch (error) {
  result = { ok: false, error: String(error.message || error) };
}
process.stdout.write(`${JSON.stringify(result)}\n`);
if (result.ok === false && !soft) process.exitCode = 1;
