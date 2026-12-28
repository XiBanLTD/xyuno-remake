import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createServer} from 'node:http';
import {createHttpApp} from '../../src/api/http-app.js';
import {adminListener, forwardAdmin, type AdminPeer} from '../../src/api/review-http.js';
import {caseListener} from '../../src/api/cases/archive-listener.js';
import {BusinessError, methodNotAllowed} from '../../src/api/errors.js';
import {dataAccessSettingsAdmin} from '../../src/api/ingest/ingest-settings.js';
import {publicLegal} from '../../src/api/legal.js';
import {sendEnvelopeFailure, allowHeader} from '../../src/api/internal-envelope.js';
import type {HttpRole} from '../../src/api/route-policy.js';
import type {AdminRequest} from '../../src/api/router.js';
import type {IngestSettingsService} from '../../src/business/ingest/ingest-settings.js';
import {listen, send, jsonHeaders} from './helpers/route-characterization.js';
/**
 * Q13/D3（用户 2026-12-28 授权）：405 带 Allow 响应头。允许的方法放在 BusinessError.details.allow，只生成响应头，不进入响应正文，
 * 所以四种信封的正文形状都不变；业务管理端转发时从上游 Allow 头读回，HEAD 收到 405 时 code 为 method_not_allowed。
 */
const token = 'internal-token-' + 'a'.repeat(32);
const principal = (actor: object) => Buffer.from(JSON.stringify(actor)).toString('base64url');
const asRoot = {Authorization: 'Bearer ' + token, 'X-Review-Actor': principal({id: 'root', role: 'superadmin', tenant_id: null})};
const wrongMethod = () => new BusinessError(405, 'method_not_allowed', '不支持此操作。', {allow: ['GET', 'POST']});

test('allowHeader 只接受由大写方法名组成的非空列表', () => {
 assert.equal(allowHeader({allow: ['GET', 'POST']}), 'GET, POST');
 for (const bad of [undefined, {}, {allow: []}, {allow: 'GET'}, {allow: ['get']}, {allow: [1]}, {allow: ['GET\r\nX: 1']}])
  assert.equal(allowHeader(bad as Record<string, unknown> | undefined), undefined);
});
test('methodNotAllowed 抛出 405，allow 在 details 中', () => {
 assert.throws(() => methodNotAllowed(['PATCH'], '需要 PATCH。'), {status: 405, code: 'method_not_allowed', details: {allow: ['PATCH']}});
 assert.throws(() => methodNotAllowed(['PATCH'], '需要 PATCH。', 'invalid_method'), {status: 405, code: 'invalid_method'});
});
for (const role of ['client', 'legacy', 'business-admin'] as HttpRole[])
 test(`公开入口（${role}）：405 带 Allow 头，allow 不进入正文`, async () => {
  const app = createHttpApp({health: async () => true, route: async () => { throw wrongMethod(); }},
   error => error instanceof BusinessError ? {status: error.status, code: error.code, message: error.message, details: error.details} : undefined, role);
  const live = await listen(createServer(app));
  try {
   const path = role === 'business-admin' ? '/admin/v1/product/x' : role === 'legacy' ? '/api/v1/x' : '/api/v1/x';
   const observed = await send(live.port, 'GET', path);
   assert.equal(observed.status, 405);
   assert.equal(observed.headers.allow, 'GET, POST');
   assert.deepEqual(observed.json, role === 'business-admin'
    ? {code: 'method_not_allowed', data: null, message: '不支持此操作。'}
    : {error: {code: 'method_not_allowed', message: '不支持此操作。'}});
  } finally { await live.close(); }
 });
test('公开入口：其他 details 仍平铺进正文', async () => {
 const app = createHttpApp({health: async () => true, route: async () => { throw new BusinessError(409, 'revision_conflict', '冲突。', {revision: 3, allow: ['GET']}); }},
  error => error instanceof BusinessError ? {status: error.status, code: error.code, message: error.message, details: error.details} : undefined, 'client');
 const live = await listen(createServer(app));
 try {
  const observed = await send(live.port, 'GET', '/api/v1/x');
  assert.deepEqual(observed.json, {error: {code: 'revision_conflict', message: '冲突。', revision: 3}});
 } finally { await live.close(); }
});
test('sendEnvelopeFailure 按 details.allow 写 Allow 头，正文不变', async () => {
 const app = express();
 app.get('/x', (_req, res) => sendEnvelopeFailure(res, 405, 'method_not_allowed', '不支持。', {allow: ['PATCH']}));
 app.get('/y', (_req, res) => sendEnvelopeFailure(res, 404, 'not_found', '不存在。'));
 const live = await listen(createServer(app));
 try {
  const withAllow = await send(live.port, 'GET', '/x');
  assert.equal(withAllow.headers.allow, 'PATCH');
  assert.deepEqual(withAllow.json, {code: 'method_not_allowed', data: null, message: '不支持。'});
  assert.equal((await send(live.port, 'GET', '/y')).headers.allow, undefined);
 } finally { await live.close(); }
});
test('内部监听器：adminListener 与案卷监听器的 405 带 Allow 头', async () => {
 const admin = adminListener(token, async () => { throw wrongMethod(); });
 const liveAdmin = await listen(admin);
 try {
  const observed = await send(liveAdmin.port, 'GET', '/internal/v1/business-admin/product/overview', {headers: asRoot});
  assert.equal(observed.status, 405);
  assert.equal(observed.headers.allow, 'GET, POST');
  assert.deepEqual(observed.json, {code: 'method_not_allowed', data: null, message: '不支持此操作。'});
 } finally { await liveAdmin.close(); }
 const caseToken = 'case-archive-token-case-archive-token-12';
 const archive = caseListener(caseToken, async () => {}, app => { app.get('/internal/v1/attached', () => { throw wrongMethod(); }); });
 const liveCase = await listen(archive);
 try {
  const observed = await send(liveCase.port, 'GET', '/internal/v1/attached', {headers: {Authorization: 'Bearer ' + caseToken, ...jsonHeaders}});
  assert.equal(observed.status, 405);
  assert.equal(observed.headers.allow, 'GET, POST');
 } finally { await liveCase.close(); }
});
test('业务管理端转发：上游 Allow 头读回 details.allow；HEAD 收到 405 时 code 为 method_not_allowed', async () => {
 const listener = adminListener(token, async () => { throw wrongMethod(); });
 const live = await listen(listener);
 try {
  const peer: AdminPeer = {origin: live.origin, token};
  const input = {
   actor: {id: 'root', role: 'superadmin', tenant_id: null}, method: 'POST', path: '/admin/v1/product/overview',
   url: new URL('/admin/v1/product/overview', 'http://127.0.0.1'), body: {}, requestId: 'request-0001',
  } as unknown as AdminRequest;
  await assert.rejects(forwardAdmin(peer, input), (error: BusinessError) => {
   assert.deepEqual([error.status, error.code, error.details.allow], [405, 'method_not_allowed', ['GET', 'POST']]);
   return true;
  });
  await assert.rejects(forwardAdmin(peer, {...input, method: 'HEAD', requestId: undefined}), (error: BusinessError) => {
   assert.deepEqual([error.status, error.code, error.details.allow], [405, 'method_not_allowed', ['GET', 'POST']]);
   return true;
  });
 } finally { await live.close(); }
});
test('已有的 405 入口都带允许的方法', async () => {
 assert.throws(() => publicLegal('POST', '/api/v1/legal'), {status: 405, details: {allow: ['GET']}});
 const settings = {} as IngestSettingsService;
 await assert.rejects(dataAccessSettingsAdmin(settings, {method: 'POST', actor: {}} as unknown as AdminRequest), {status: 405, details: {allow: ['GET', 'PATCH']}});
});
