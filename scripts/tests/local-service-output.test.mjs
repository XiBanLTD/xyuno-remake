import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const runner = new URL('../lib/local-service-output.mjs', import.meta.url);
test('streams both outputs, redacts credentials in terminal and file, preserves exit status', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xyuno-log-test-'));
  try {
    const token = join(dir, 'token');
    const config = join(dir, 'config.json');
    const log = join(dir, 'service.log');
    await writeFile(token, 'file-token-sensitive');
    await writeFile(config, JSON.stringify({ root_token: 'config-token-sensitive' }));
    const script = `console.log('env-secret-sensitive file-token-sensitive config-token-sensitive');
      console.error('Authorization: Bearer opaque-credential postgresql://user:password@localhost/db'); process.exitCode = 7;`;
    const child = spawn(process.execPath, [runner.pathname, 'test', log, process.execPath, '-e', script], {
      env: { ...process.env, DEMO_SECRET: 'env-secret-sensitive', SERVICE_TOKEN_FILE: token, SERVICE_ADMIN_CONFIG: config },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(code, 7);
    assert.match(stdout, /\[test\] \[REDACTED\]/);
    assert.doesNotMatch(stdout, /Authorization/);
    assert.match(stderr, /Authorization/);
    const output = stdout + stderr;
    assert.match(output, /\[test\]/);
    assert.match(output, /服务退出：code=7/);
    for (const text of [output, await readFile(log, 'utf8')]) {
      assert.match(text, /\[REDACTED\]/);
      assert.doesNotMatch(text, /env-secret-sensitive|file-token-sensitive|config-token-sensitive|opaque-credential|user:password/);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('forwards termination to the service and waits for its shutdown output', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xyuno-log-stop-'));
  try {
    const log = join(dir, 'service.log');
    const child = spawn(process.execPath, [runner.pathname, 'test', log, process.execPath, '-e',
      `process.on('SIGTERM', () => { console.log('stopped'); process.exit(0); }); console.log('ready'); setInterval(() => {}, 1000);`]);
    let output = '';
    await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.stdout.on('data', chunk => { output += chunk; if (output.includes('ready')) resolve(); });
    });
    const closed = once(child, 'close');
    child.kill('SIGTERM');
    const [code] = await closed;
    assert.equal(code, 0);
    assert.match(await readFile(log, 'utf8'), /stopped/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
