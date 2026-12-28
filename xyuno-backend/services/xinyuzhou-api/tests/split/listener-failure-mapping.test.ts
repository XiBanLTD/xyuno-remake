import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createServer} from 'node:http';
import {adminListener} from '../../src/api/review-http.js';
import {registerCaseEnrichment} from '../../src/api/cases/enrichment.js';
import {BusinessError as RuleError} from '../../src/business/rules.js';
import type {CaseEnrichment} from '../../src/business/cases/enrichment.js';
import {listen, send, jsonHeaders} from './helpers/route-characterization.js';
/**
 * D3（用户 2026-12-28 授权）：
 * Q3 内部监听器的业务规则错误（RuleError）按其类别映射为对应 4xx/5xx，而不是通用 500。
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
