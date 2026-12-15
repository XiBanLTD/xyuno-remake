import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
const source = readFileSync(new URL('../run-business-admin.sh', import.meta.url), 'utf8');
const selection = source.slice(source.indexOf('# Never attach'), source.indexOf('pids=()'));
function select(occupied = [], explicit = '') {
  return spawnSync('bash', ['-c', `set -euo pipefail
ports=(18185 18187 18189 5175)
lsof() { case "$*" in ${occupied.map(p => `*TCP:${p}' '*`).join('|') || 'never'}) return 0;; *) return 1;; esac; }
${selection}
printf '%s' "$auth_origin"`], {encoding:'utf8', env:{...process.env, BUSINESS_ADMIN_AUTH_PORT:explicit}});
}
test('auth selects an owned port without reusing occupied services', () => {
  for (const [occupied, port] of [[[],18086],[[18086],18186],[[18086,18186],18188],[[18086,18186,18188],18190]]) {
    const result = select(occupied);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `http://127.0.0.1:${port}`);
  }
  assert.equal(select([], '18200').stdout, 'http://127.0.0.1:18200');
  for (const invalid of ['18185','0','65536','bad']) assert.notEqual(select([],invalid).status,0);
});
test('all authentication consumers and readiness use the selected origin', () => {
  assert.equal((source.match(/WEBAPP2_MANAGEMENT_URL="\$auth_origin" ADMIN_AUTH_ORIGIN="\$auth_origin"/g)||[]).length,2);
  assert.equal((source.match(/BUSINESS_ADMIN_AUTH_TARGET="\$auth_origin"/g)||[]).length,2);
  assert.match(source, /PORT="\$auth_port"/);
  assert.match(source, /"\$auth_origin\/healthz"/);
  execFileSync('bash',['-n',new URL('../run-business-admin.sh',import.meta.url).pathname]);
});
