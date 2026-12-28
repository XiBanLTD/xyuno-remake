import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createServer} from 'node:http';
import {adminListener} from '../../src/api/review-http.js';
import {caseListener} from '../../src/api/cases/archive-listener.js';
import {registerCaseEnrichment} from '../../src/api/cases/enrichment.js';
import {BusinessError as RuleError} from '../../src/business/rules.js';
import type {CaseEnrichment} from '../../src/business/cases/enrichment.js';
import {listen, send, jsonHeaders} from './helpers/route-characterization.js';
/**
 * D3（用户 2026-12-28 授权）：
 * Q3 内部监听器的业务规则错误（RuleError）按其类别映射为对应 4xx/5xx，而不是通用 500；
 * Q4 「案卷事件尚未确认。」只用于案卷事件路由，其他路由用通用文案；错误带 retry_after 时发 Retry-After，503 缺省发 Retry-After: 5。
 */
const token = 'internal-token-' + 'a'.repeat(32);
const bearer = {Authorization: 'Bearer ' + token};
const principal = (actor: object) => Buffer.from(JSON.stringify(actor)).toString('base64url');
const asRoot = {...bearer, 'X-Review-Actor': principal({id: 'root', role: 'superadmin', tenant_id: null})};
async function withServer<T>(server: ReturnType<typeof createServer>, run: (port: number) => Promise<T>) {
 const live = await listen(server);
 try { return await run(live.port); } finally { await live.close(); }
}
test('Q3 adminListener：业务规则错误按类别返回 4xx，其余未知错误仍是通用 500', async () => {
 let fail: () => never = () => { throw new RuleError('invalid', 'bad_input', '输入无效。'); };
 const server = adminListener(token, async () => fail());
 await withServer(server, async port => {
  const read = () => send(port, 'GET', '/internal/v1/business-admin/product/overview', {headers: asRoot});
  for (const [kind, status] of [['invalid', 400], ['missing', 404], ['forbidden', 403], ['conflict', 409], ['unavailable', 503], ['rate_limited', 429]] as const) {
   fail = () => { throw new RuleError(kind, 'rule_' + kind, '规则 ' + kind); };
   const observed = await read();
   assert.equal(observed.status, status, kind);
   assert.deepEqual(observed.json, {code: 'rule_' + kind, data: null, message: '规则 ' + kind});
  }
  // 规则错误的 details.retry_after 与已有 BusinessError 一样转成 Retry-After。
  fail = () => { throw new RuleError('rate_limited', 'slow_down', '稍后再试。', {retry_after: 9}); };
  const limited = await read();
  assert.deepEqual([limited.status, limited.headers['retry-after']], [429, '9']);
  fail = () => { throw new Error('boom'); };
  const unknown = await read();
  assert.deepEqual([unknown.status, unknown.json], [500, {code: 'internal_error', data: null, message: '操作未完成，请稍后重试。'}]);
 });
});
test('Q3 案卷展示接口：业务规则错误按类别返回 4xx，其余仍是 500「案卷关联数据读取失败。」', async () => {
 let fail: () => never = () => { throw new RuleError('forbidden', 'case_forbidden', '无权查看案卷。'); };
 const service = {load: async () => fail(), searchAccounts: async () => fail()} as unknown as CaseEnrichment;
 const app = express();
 app.use(express.json());
 registerCaseEnrichment(app, Promise.resolve(), service);
 await withServer(createServer(app), async port => {
  const headers = {...asRoot, ...jsonHeaders};
  const body = JSON.stringify({domain: 'review', ids: ['a']});
  const rule = await send(port, 'POST', '/internal/v1/case-display', {headers, body});
  assert.deepEqual([rule.status, rule.json.code], [403, 'case_forbidden']);
  fail = () => { throw new Error('boom'); };
  const unknown = await send(port, 'POST', '/internal/v1/case-display', {headers, body});
  assert.deepEqual([unknown.status, unknown.json.message], [500, '案卷关联数据读取失败。']);
 });
});
test('Q4 案卷监听器：案卷事件文案只用于案卷事件路由，Retry-After 随错误发出', async () => {
 let fail: () => never = () => { throw new Error('boom'); };
 const caseToken = 'case-archive-token-case-archive-token-12';
 const server = caseListener(caseToken, async () => fail(), app => {
  app.get('/internal/v1/attached', () => fail());
  app.post('/internal/v1/attached', () => fail());
 });
 await withServer(server, async port => {
  const headers = {Authorization: 'Bearer ' + caseToken, ...jsonHeaders};
  const event = {domain: 'review', event_id: 'e', case_id: 'c', attempt_id: 'a', tenant_id: 't', account_id: 'u', status: 'approved', version: '1',
   submitted_at: '2026-01-01T00:00:00Z', recorded_at: '2026-01-01T00:00:00Z', evidence: {}, outcome: {}};
  const post = (target: string) => send(port, 'POST', target, {headers, body: JSON.stringify(event)});
  const events = await post('/internal/v1/case-events');
  assert.deepEqual([events.status, events.json.message], [500, '案卷事件尚未确认。']);
  assert.equal((await post('/internal/v1/case-events/')).json.message, '案卷事件尚未确认。', '结尾斜杠与 Express 一致');
  // Q13/D3 用户 2026-12-28 授权（T13-9）：路由区分大小写，另一种大小写不是案卷事件路由，是 404 而不是「案卷事件尚未确认。」。
  const otherCase = await post('/Internal/V1/Case-Events/');
  assert.deepEqual([otherCase.status, otherCase.json.code], [404, 'not_found']);
  const other = await send(port, 'GET', '/internal/v1/attached', {headers});
  assert.deepEqual([other.status, other.json.code, other.json.message], [500, 'internal_error', '操作未完成，请稍后重试。']);
  // 可重试的失败带 Retry-After：错误自带 retry_after 用它，503 缺省 5 秒，其余状态不发。
  fail = () => { throw new RuleError('unavailable', 'later', '稍后重试。', {retry_after: 12}); };
  for (const target of ['/internal/v1/case-events', '/internal/v1/attached']) {
   const observed = target.endsWith('events') ? await post(target) : await send(port, 'GET', target, {headers});
   assert.deepEqual([observed.status, observed.json.code, observed.headers['retry-after']], [503, 'later', '12'], target);
  }
  fail = () => { throw new RuleError('unavailable', 'later', '稍后重试。'); };
  assert.equal((await post('/internal/v1/case-events')).headers['retry-after'], '5');
  fail = () => { throw new RuleError('conflict', 'busy', '冲突。', {retry_after: 3}); };
  assert.equal((await post('/internal/v1/case-events')).headers['retry-after'], '3', '带 retry_after 的错误都发出');
  fail = () => { throw new RuleError('conflict', 'busy', '冲突。'); };
  const conflict = await post('/internal/v1/case-events');
  assert.deepEqual([conflict.status, conflict.headers['retry-after']], [409, undefined]);
 });
});
