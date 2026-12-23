import fs from 'node:fs';

let result;
try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { readGate } = await import('../lib/read-gate.mjs');
  result = readGate(input);
} catch {
  result = { allow: true, warning: '결정·정정 읽기 관문을 실행할 수 없습니다.' };
}
process.stdout.write(JSON.stringify(result));
