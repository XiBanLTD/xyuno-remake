import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const source = readFileSync(new URL('../run-business-admin.sh', import.meta.url), 'utf8');
const config = source.slice(source.indexOf('port_base='), source.indexOf('# Never attach'));
function ports(base, technical = '') {
  return spawnSync('bash', ['-c', `set -euo pipefail
run=/nonexistent
 dev=/nonexistent
technical_port=${technical}
${config}
printf '%s ' "$client" "$admin" "$peer" "$case_port" "$ui"`], {
    encoding: 'utf8', env: { ...process.env, BUSINESS_ADMIN_PORT_BASE: base },
  });
}
test('business port offsets and fixed UI are preserved', () => {
  assert.equal(ports('18180').stdout, '18185 18187 18189 18190 5175 ');
  assert.equal(ports('18380').stdout, '18385 18387 18389 18390 5175 ');
  assert.equal(ports('65525').status, 0);
  for (const base of ['', '0', '-1', '018180', '65526', 'bad', '5170']) {
    assert.notEqual(ports(base).status, 0, base);
  }
  assert.equal(ports('18380', '18385').status, 0); // external shell variable is ignored
});
test('stop and conflict diagnostics describe ownership without exposing process arguments', () => {
  assert.match(source, /没有本启动器管理的活动服务；其他进程的端口占用不受影响/);
  assert.match(source, /lsof -w -a -p "\$listener_pid" -d cwd -Fn/);
  assert.match(source, /CASE_ARCHIVE_BUSINESS_ORIGIN="http:\/\/127\.0\.0\.1:\$case_port"/);
  assert.match(source, /CASE_ARCHIVE_INTERNAL_PORT="\$case_port"/);
  assert.equal((source.match(/BUSINESS_ADMIN_API_TARGET="http:\/\/127\.0\.0\.1:\$admin"/g) || []).length, 2);
  assert.match(source, /CLIENT_API_ORIGIN=http:\/\/127\.0\.0\.1:%s bash/);
});

test('real launcher diagnoses conflict even when cwd is unavailable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'admin-launcher-'));
  try {
    for (const path of ['scripts', 'bin', '.runtime/dev-admin/pgdata', '.runtime/business-admin-local']) mkdirSync(join(dir, path), {recursive:true});
    writeFileSync(join(dir, 'scripts/run-business-admin.sh'), source);
    const dev = join(dir, '.runtime/dev-admin');
    for (const name of ['service.token', 'service-admin.json', 'pgdata/PG_VERSION']) writeFileSync(join(dev,name), 'test');
    writeFileSync(join(dev,'socket-path'), '/private/tmp/xyuno-admin-pg-test');
    writeFileSync(join(dir,'bin/lsof'), `#!/bin/bash
case "$*" in
  *TCP:18185*) printf 'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n bun 123 user 1 IPv4 1 0 TCP localhost:18185\n';;
  *) exit 1;;
esac
`, {mode:0o755});
    const env = {...process.env, PATH:join(dir,'bin')+':'+process.env.PATH};
    delete env.BUSINESS_ADMIN_PORT_BASE;
    delete env.BUSINESS_ADMIN_AUTH_PORT;
    const invoke = (mode = 'dev') => spawnSync('bash',[join(dir,'scripts/run-business-admin.sh'),mode],{encoding:'utf8',env});
    let result = invoke();
    assert.equal(result.status,1);
    assert.match(result.stderr,/PID 123 工作目录：无法读取/);
    assert.ok(result.stderr.includes(`BUSINESS_ADMIN_PORT_BASE=18380 bash "${dir}/scripts/run-business-admin.sh" dev`));
    assert.ok(invoke('run').stderr.includes(`bash "${dir}/scripts/run-business-admin.sh" run`));
    assert.match(result.stderr,/本次未启动服务/);
    writeFileSync(join(dev,'technical-readonly.json'),JSON.stringify({port:18190}));
    result = invoke();
    assert.match(result.stderr,/本次未启动服务/); // inactive case port is available
    writeFileSync(join(dir,'.runtime/business-admin-local/history-preview.enabled'),'');
    writeFileSync(join(dir,'.runtime/business-admin-local/case.token'),'test');
    assert.match(invoke().stderr,/监听端口配置重复/);
    writeFileSync(join(dev,'technical-readonly.json'),JSON.stringify({port:5175}));
    assert.match(invoke().stderr,/监听端口配置重复/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
