// Own the child process so launcher cleanup still stops the entire service/watch tree.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [name, logFile, command, ...args] = process.argv.slice(2);
if (!name || !logFile || !command) throw Error('Expected service name, log file and command');
const secrets = new Set();
function collect(value, key = '') {
  if (value && typeof value === 'object') {
    for (const [field, item] of Object.entries(value)) collect(item, /token|secret|password|access.?key|hmac/i.test(key) ? key : field);
  } else if (typeof value === 'string' && value.length >= 8 && /token|secret|password|access.?key|hmac/i.test(key)) {
    secrets.add(value);
  }
}
collect(process.env);
for (const [key, path] of Object.entries(process.env)) {
  if (!path || !/(?:TOKEN_FILE|SECRET_FILE|SERVICE_ADMIN_CONFIG)$/.test(key)) continue;
  const value = readFileSync(path, 'utf8').trim();
  if (key === 'SERVICE_ADMIN_CONFIG') collect(JSON.parse(value));
  else if (value) secrets.add(value);
}
const knownSecrets = [...secrets].sort((a, b) => b.length - a.length);
function redact(line) {
  for (const secret of knownSecrets) line = line.split(secret).join('[REDACTED]');
  return line.replace(/(Bearer\s+)\S+/gi, '$1[REDACTED]')
    .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[REDACTED]@');
}
writeFileSync(logFile, '', { mode: 0o600 });
const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  const lines = createInterface({ input });
  lines.on('line', line => {
    const safe = redact(line);
    appendFileSync(logFile, safe + '\n');
    output.write(`[${name}] ${safe}\n`);
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', error => {
  const line = `[${name}] 启动失败：${error.code || error.name}\n`;
  appendFileSync(logFile, line);
  process.stderr.write(line);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1);
  if (process.exitCode) process.stderr.write(`[${name}] 服务退出：code=${code ?? '-'} signal=${signal ?? '-'}\n`);
});
