import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundFailure } from '../../src/runtime/business-admin.js';

test('Business background task failures log the task and a redacted error chain', t => {
  const lines = [];
  const original = console.error;
  console.error = line => { lines.push(line); };
  t.after(() => { console.error = original; });
  const error = Object.assign(new TypeError('select * from accounts where phone = 13800000000'), { code: '23505' });
  backgroundFailure('user_data_sync')(new Error('wrapper', { cause: error }));
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.event, 'background_failure');
  assert.equal(record.service, 'business-admin-server');
  assert.equal(record.task, 'user_data_sync');
  assert.deepEqual(record.failure.map(item => item.category), ['Error', 'TypeError']);
  assert.equal(record.failure[1].code, '23505');
  assert.doesNotMatch(lines[0], /13800000000|select|wrapper/);
});
