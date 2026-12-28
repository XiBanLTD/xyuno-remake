import test from 'node:test';
import assert from 'node:assert/strict';
import {VoiceController} from '../../src/api/voices/controller.js';
import {ResourceController} from '../../src/api/resources/controller.js';
import {ControlController} from '../../src/api/admin/control.js';
import {InvitationsController} from '../../src/api/auth/invitations.js';
import {announcementPath, announcementsAdmin} from '../../src/api/announcements.js';
import {adminRequest, type LegacyAdminRequest} from '../../src/api/product/operations-admin.js';
import {legacyAsync} from '../../src/api/failures.js';
import type {AdminRequest} from '../../src/api/router.js';
import {BusinessError as RuleError} from '../../src/business/rules.js';

/**
 * Characterization of the per-module routing tables the router and the admin dispatcher delegate to:
 * voices, resources, control, invitations, announcements and the operations-admin path table.
 * Each block feeds a recording stub service, so the assertions state which operation a method and path select,
 * and what happens to requests no table entry accepts.
 */
const account = {id: 'acct-1', tenant_id: 'tenant-a', grants: []} as never;
const key = '123e4567-e89b-42d3-a456-426614174000';
// The controllers throw rule errors; the runtime maps them with legacyAsync, so the same mapping is used here.
const outcome = async (run: () => unknown) => {
 try { return {value: await legacyAsync(async () => run())}; }
 catch (error) { const {status, code, details} = error as {status?: number; code?: string; details?: {allow?: string[]}}; return {status, code, name: (error as Error).name, ...(details?.allow ? {allow: details.allow} : {})}; }
};

test('voices: path normalization, method gates and the order of the regular expressions', async () => {
 const calls: unknown[] = [];
 const service = {
  list: async () => ({items: ['v'], enabled: true}),
  registration: async (_a: unknown, body: unknown, id: unknown) => { calls.push(['registration', body, id]); return 'registration'; },
  call: async (_a: unknown, input: unknown) => { calls.push(input); return 'call'; },
  tts: async (_a: unknown, body: unknown, id: unknown) => { calls.push(['tts', body, id]); return 'tts'; },
 };
 const controller = new VoiceController(service as never);
 const run = (method: string, path: string, body: unknown = {}, requestId: unknown = key) => {
  calls.length = 0;
  return outcome(() => controller.handle({account, method, path, body, requestId}));
 };
 const selected = async (method: string, path: string, body?: unknown, requestId?: unknown) => {
  const result = await run(method, path, body, requestId);
  return {...result, calls: [...calls]};
 };

 // Handled routes. The `/api/v1` prefix and one trailing slash are removed, so the router can pass the raw path.
 assert.deepEqual((await selected('GET', '/voices')).value, {items: ['v'], enabled: true});
 assert.deepEqual((await selected('GET', '/api/v1/voices')).value, {items: ['v'], enabled: true});
 assert.deepEqual((await selected('GET', '/voices/')).value, {items: ['v'], enabled: true});
 assert.deepEqual((await selected('GET', '/voices/capabilities')).value, {enabled: true}, 'capabilities are the list without its items');
 assert.deepEqual(await selected('POST', '/voices/registrations', {a: 1}), {value: 'registration', calls: [['registration', {a: 1}, key]]});
 assert.deepEqual(await selected('GET', '/voices/jobs/j1'), {value: 'call', calls: [{action: 'status', id: 'j1'}]});
 assert.deepEqual(await selected('GET', '/voices/registrations/r1'), {value: 'call', calls: [{action: 'status', id: 'r1'}]});
 assert.deepEqual(await selected('POST', '/voices/jobs/j1/cancel'), {value: 'call', calls: [{action: 'cancel', id: 'j1'}]});
 assert.deepEqual(await selected('GET', '/voices/jobs/j1/audio'), {value: 'call', calls: [{action: 'audio', id: 'j1'}]});
 assert.deepEqual(await selected('GET', '/voices/v%201/binding'), {value: 'call', calls: [{action: 'binding_status', voice_id: 'v 1'}]});
 assert.deepEqual(await selected('POST', '/voices/v1/binding'), {value: 'call', calls: [{action: 'binding', operation_id: key, voice_id: 'v1'}]});
 assert.deepEqual(await selected('DELETE', '/voices/v1/binding'), {value: 'call', calls: [{action: 'unbinding', operation_id: key, voice_id: 'v1'}]});
 assert.deepEqual(await selected('POST', '/voices/v1/prepare'), {value: 'call', calls: [{action: 'prepare', voice_id: 'v1'}]});
 assert.deepEqual(await selected('POST', '/voices/v1/preview'), {value: 'call', calls: [{action: 'preview', operation_id: key, voice_id: 'v1'}]});
 assert.deepEqual(await selected('DELETE', '/voices/v1'), {value: 'call', calls: [{action: 'deletion', operation_id: key, voice_id: 'v1'}]});
 assert.deepEqual(await selected('POST', '/voices/tts', {t: 1}), {value: 'tts', calls: [['tts', {t: 1}, key]]});

 // Anything else is "not mine": the handler returns undefined and the router tries the next handler. There is no 405.
 for (const [method, path] of [
  ['HEAD', '/voices'], ['OPTIONS', '/voices'], ['POST', '/voices'], ['PUT', '/voices'], ['PATCH', '/voices/v1'],
  ['GET', '/Voices'], ['GET', '/voices//'], ['GET', '/voices/jobs/j1/x'], ['GET', '/voices/registrations'],
  ['POST', '/voices/capabilities'], ['GET', '/voices/jobs/j1/cancel'], ['POST', '/voices/jobs/j1/audio'],
  ['PUT', '/voices/v1/binding'], ['GET', '/voices/v1/prepare'], ['GET', '/voices/tts'], ['GET', '/voices/v1'],
  ['GET', '/voices/a/b/binding'], ['POST', '/api/v1/voices/tts/x'],
 ]) {
  const result = await selected(method, path);
  assert.deepEqual({value: result.value, calls: result.calls}, {value: undefined, calls: []}, method + ' ' + path);
 }

 // Registered order matters: a later, more general pattern still wins for names that collide with a fixed route.
 assert.deepEqual((await selected('DELETE', '/voices/tts')).calls, [{action: 'deletion', operation_id: key, voice_id: 'tts'}], 'DELETE /voices/tts deletes a voice called tts');
 assert.deepEqual((await selected('DELETE', '/voices/capabilities')).calls, [{action: 'deletion', operation_id: key, voice_id: 'capabilities'}]);
 assert.deepEqual((await selected('GET', '/voices/jobs/capabilities')).calls, [{action: 'status', id: 'capabilities'}]);

 // Validation order: body shape, then request id for operations that need one.
 assert.equal((await selected('POST', '/voices/jobs/j1/cancel', {x: 1})).code, 'unknown_field');
 assert.equal((await selected('POST', '/voices/v1/prepare', {x: 1})).code, 'unknown_field');
 assert.equal((await selected('POST', '/voices/v1/preview', {}, 'not-a-uuid')).code, 'idempotency_key_required');
 assert.equal((await selected('POST', '/voices/v1/preview', {x: 1}, 'not-a-uuid')).code, 'idempotency_key_required', 'the request id is checked before the body');
 assert.equal((await selected('DELETE', '/voices/v1/binding', {}, null)).code, 'idempotency_key_required');
 assert.equal((await selected('GET', '/voices/v1/binding', {}, null)).status, undefined, 'a read needs no request id');
 // D3 用户 2026-12-28 授权修复：非法百分号编码返回 400 invalid_voice_id（原先 decodeURIComponent 抛出的 URIError 无人映射，返回 500），不调用服务；
 // 解码仍在原位置发生，所以请求标识与请求体的校验顺序不变。
 for (const [method, path] of [['GET', '/voices/%ZZ/binding'], ['POST', '/voices/%ZZ/binding'], ['DELETE', '/voices/%ZZ/binding'], ['POST', '/voices/%ZZ/prepare'], ['POST', '/voices/%E0%A4%A/preview'], ['DELETE', '/voices/%ZZ']]) {
  const malformed = await selected(method, path);
  assert.deepEqual({status: malformed.status, code: malformed.code, calls: malformed.calls}, {status: 400, code: 'invalid_voice_id', calls: []}, method + ' ' + path);
 }
 assert.equal((await selected('DELETE', '/voices/%ZZ', {}, 'not-a-uuid')).code, 'idempotency_key_required', 'the request id is still checked before the path is decoded');
 assert.equal((await selected('POST', '/voices/%ZZ/prepare', {x: 1})).code, 'unknown_field', 'the body is still checked before the path is decoded');
});
test('resources: read and write operation tables, with unknown shapes passed to the service as operation "unknown"', async () => {
 const seen: {read?: Record<string, unknown>; write?: Record<string, unknown>; key?: unknown}[] = [];
 const service = {
  read: async (_a: unknown, request: Record<string, unknown>) => { seen.push({read: request}); return 'read'; },
  write: async (_a: unknown, key: unknown, request: Record<string, unknown>) => { seen.push({write: request, key}); return 'write'; },
  me: async () => 'me',
 };
 const controller = new ResourceController(service as never);
 const query = (value = '') => new URLSearchParams(value);
 const read = async (path: string, search = '', method = 'GET') => {
  seen.length = 0;
  await controller.route(account, method, path, query(search), {}, 'k1');
  return seen[0].read ? {kind: 'read', operation: seen[0].read.operation, id: seen[0].read.id} : {kind: 'write', operation: seen[0].write!.operation, id: seen[0].write!.id, childId: seen[0].write!.childId};
 };
 const operation = async (method: string, path: string) => (await read(path, '', method) as {operation: string}).operation;

 // The id is the second segment (the third under /discovery); list entries have none, and '/discovery/works' has an undefined one.
 const reads: [string, string, string | undefined][] = [
  ['/me/drafts', 'drafts', 'drafts'], ['/works', 'work-list', ''], ['/publications', 'publication-list', ''], ['/discovery/works', 'discovery', undefined],
  ['/personas', 'persona-list', ''], ['/profile', 'profile', ''], ['/conversations', 'conversation-list', ''],
  ['/works/w1', 'work', 'w1'], ['/publications/p1', 'publication', 'p1'], ['/personas/x', 'persona', 'x'], ['/conversations/c1', 'conversation', 'c1'],
  ['/discovery/works/w1', 'public-work', 'w1'],
  ['/conversations/c1/view', 'conversation-view', 'c1'], ['/conversations/c1/messages', 'conversation-messages', 'c1'], ['/conversations/c1/context', 'conversation-context', 'c1'],
  ['/conversations/c1/other', 'conversation-unknown-child', 'c1'],
 ];
 for (const [path, expected, id] of reads) assert.deepEqual(await read(path), {kind: 'read', operation: expected, id}, path);
 // Table lookups are exact on the raw string: a trailing slash or a different case selects "unknown", and the service answers.
 assert.equal(await operation('GET', '/works/'), 'unknown');
 assert.equal(await operation('GET', '/Works'), 'unknown');
 assert.equal(await operation('GET', '/personas/'), 'unknown');
 assert.equal(await operation('GET', '/me/drafts/'), 'unknown');
 assert.equal(await operation('GET', '/discovery/works/'), 'unknown', 'the id is missing, so only the list entry could have matched');
 // Entries chosen by segment count ignore empty segments, so those tolerate slashes.
 assert.equal(await operation('GET', '/works/w1/'), 'work');
 assert.equal(await operation('GET', '//works//w1'), 'work');
 assert.equal(await operation('GET', '/conversations/c1/view/'), 'conversation-view');
 assert.equal(await operation('GET', '/Conversations/c1'), 'unknown');

 const writes: [string, string, string][] = [
  ['DELETE', '/assets/a1', 'asset-delete'], ['POST', '/migration/workspace', 'workspace-import'], ['PATCH', '/me/preferences', 'preferences-update'],
  ['POST', '/works', 'work-create'], ['PATCH', '/works/w1', 'work-update'], ['DELETE', '/works/w1', 'work-delete'],
  ['POST', '/publications', 'publication-create'], ['PATCH', '/publications/p1', 'publication-update'], ['DELETE', '/publications/p1', 'publication-delete'],
  ['POST', '/discovery/works/w1/copies', 'publication-copy'], ['POST', '/personas', 'persona-create'],
  ['PATCH', '/personas/x', 'persona-change'], ['DELETE', '/personas/x', 'persona-change'], ['POST', '/personas/x', 'persona-change'],
  ['PATCH', '/profile/settings', 'profile-settings'], ['PATCH', '/profile/facts/f1', 'profile-fact'], ['DELETE', '/profile/facts/f1', 'profile-fact'],
  ['POST', '/conversations', 'conversation-create'], ['PATCH', '/conversations/c1', 'conversation-update'], ['DELETE', '/conversations/c1', 'conversation-delete'],
  ['POST', '/conversations/c1/memories', 'conversation-memory'], ['PATCH', '/conversations/c1/memories/m1', 'conversation-memory'], ['DELETE', '/conversations/c1/memories/m1', 'conversation-memory'],
  ['PATCH', '/conversations/c1/state', 'conversation-state'], ['PATCH', '/conversations/c1/appearance', 'conversation-appearance'],
  ['POST', '/conversations/c1/saves', 'conversation-save'], ['DELETE', '/conversations/c1/saves/s1', 'conversation-delete-save'],
  ['POST', '/conversations/c1/saves/s1/restore', 'conversation-restore'], ['POST', '/conversations/c1/candidates/k1/select', 'conversation-select'],
  ['POST', '/conversations/c1/rollback', 'conversation-rollback'],
 ];
 for (const [method, path, expected] of writes) assert.equal(await operation(method, path), expected, method + ' ' + path);
 // A mismatched method or shape is not rejected here; it is an "unknown" write and the service decides.
 for (const [method, path] of [['PUT', '/works'], ['HEAD', '/works'], ['OPTIONS', '/works/w1'], ['POST', '/works/w1'], ['PATCH', '/works'], ['DELETE', '/works'],
  ['POST', '/works/'], ['POST', '/Works'], ['PATCH', '/me/preferences/'], ['POST', '/conversations/c1/state'], ['DELETE', '/conversations/c1/memories']]) {
  assert.equal(await operation(method, path), 'unknown', method + ' ' + path);
 }
 // The idempotency key, ids and the raw path reach the service unchanged.
 seen.length = 0;
 await controller.route(account, 'POST', '/discovery/works/w1/copies', query(), {b: 1}, 'k9');
 assert.deepEqual(seen[0], {write: {operation: 'publication-copy', id: 'w1', childId: 'copies', method: 'POST', path: '/discovery/works/w1/copies', body: {b: 1}}, key: 'k9'});
});

test('control: first segment decides ownership, the tenant is resolved before the method, and the method is checked before the key (Q13/D3)', async () => {
 const calls: string[] = [];
 const service = {
  migrate: async () => { calls.push('migrate'); },
  listPolicies: async (tenant: unknown) => { calls.push('listPolicies ' + JSON.stringify(tenant)); return 'policies'; },
  saveCapability: async (input: Record<string, unknown>) => { calls.push('saveCapability ' + input.operation + ' ' + input.id + ' ' + JSON.stringify(input.tenant)); return 'saved'; },
  listTasks: async (...args: unknown[]) => { calls.push('listTasks ' + JSON.stringify(args)); return 'tasks'; },
  listActions: async (...args: unknown[]) => { calls.push('listActions ' + JSON.stringify(args)); return 'actions'; },
 };
 const controller = new ControlController(service as never);
 const root = {id: 'root', role: 'superadmin', tenant_id: null};
 const dealer = {id: 'dealer', role: 'dealer', tenant_id: 'tenant-d'};
 const run = async (actor: object, method: string, path: string, options: {requestId?: unknown; body?: Record<string, unknown>} = {}) => {
  calls.length = 0;
  const result = await outcome(() => controller.handle({actor, method, path: path.split('?')[0], url: new URL(path, 'http://internal'), body: options.body, requestId: options.requestId} as never));
  return {...result, calls: [...calls]};
 };
 const requestId = 'key-12345678';

 // Ownership: anything outside the three words returns undefined before migration or tenant resolution.
 for (const path of ['/admin/v1/Capabilities', '/admin/v1/capabilitiesx', '/admin/v1/product/capabilities', '/admin/v1', '/other']) {
  assert.deepEqual(await run(root, 'GET', path), {value: undefined, calls: []}, path);
 }
 // The `/admin/v1` prefix is optional and empty segments are ignored, so a trailing or doubled slash still selects the capability list.
 for (const path of ['/admin/v1/capabilities', '/admin/v1/capabilities/', '/admin/v1//capabilities', '/capabilities', '//capabilities//']) {
  assert.deepEqual(await run(root, 'GET', path), {value: 'policies', calls: ['migrate', 'listPolicies null']}, path);
 }
 // Capability writes: the method is judged before the key. Q13/D3 用户 2026-12-28 授权（T13-4）：HEAD、PUT、DELETE、OPTIONS 不带 key 现在是 405（原为 400），
 // POST /capabilities 与 PATCH /capabilities/{id} 缺 key 仍是 400。
 for (const method of ['HEAD', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
  assert.deepEqual({status: (await run(root, method, '/admin/v1/capabilities')).status, code: (await run(root, method, '/admin/v1/capabilities')).code}, {status: 405, code: 'method_not_allowed'}, method);
  assert.equal((await run(root, method, '/admin/v1/capabilities', {requestId: 'short'})).code, 'method_not_allowed', method + ' short');
 }
 assert.equal((await run(root, 'POST', '/admin/v1/capabilities')).code, 'idempotency_key_required', 'POST');
 assert.equal((await run(root, 'POST', '/admin/v1/capabilities', {requestId: 'short'})).code, 'idempotency_key_required', 'POST short');
 assert.equal((await run(root, 'PATCH', '/admin/v1/capabilities/c1')).code, 'idempotency_key_required', 'PATCH id');
 assert.equal((await run(root, 'PATCH', '/admin/v1/capabilities/c1', {requestId: 'short'})).code, 'idempotency_key_required', 'PATCH id short');
 // 405 的 Allow：集合是 GET、POST，单个能力是 PATCH；先于 key 判定，不写入任何幂等记录。
 assert.deepEqual((await run(root, 'PUT', '/admin/v1/capabilities')).allow, ['GET', 'POST']);
 assert.deepEqual((await run(root, 'DELETE', '/admin/v1/capabilities/c1')).allow, ['PATCH']);
 assert.deepEqual((await run(root, 'DELETE', '/admin/v1/capabilities')).calls, ['migrate']);
 for (const [method, path] of [['PUT', '/admin/v1/capabilities'], ['HEAD', '/admin/v1/capabilities'], ['DELETE', '/admin/v1/capabilities/c1'], ['POST', '/admin/v1/capabilities/c1'], ['PATCH', '/admin/v1/capabilities'], ['PATCH', '/admin/v1/capabilities/c1/x']]) {
  const result = await run(root, method, path, {requestId});
  assert.deepEqual({status: result.status, code: result.code, calls: result.calls}, {status: 405, code: 'method_not_allowed', calls: ['migrate']}, method + ' ' + path);
 }
 assert.deepEqual((await run(root, 'POST', '/admin/v1/capabilities', {requestId})).calls, ['migrate', 'saveCapability create undefined null']);
 assert.deepEqual((await run(root, 'PATCH', '/admin/v1/capabilities/c1/', {requestId})).calls, ['migrate', 'saveCapability update c1 null']);

 // Tasks and actions are read-only and take exactly one segment; the method gate does not need a key.
 for (const [method, path] of [['POST', '/admin/v1/tasks'], ['HEAD', '/admin/v1/tasks'], ['PUT', '/admin/v1/actions'], ['GET', '/admin/v1/tasks/t1'], ['GET', '/admin/v1/actions/a1']]) {
  const result = await run(root, method, path, {requestId});
  assert.deepEqual({status: result.status, code: result.code}, {status: 405, code: 'method_not_allowed'}, method + ' ' + path);
 }
 assert.equal((await run(root, 'GET', '/admin/v1/tasks')).value, 'tasks');
 assert.equal((await run(root, 'GET', '/admin/v1/actions/')).value, 'actions');
 // Tenant resolution happens before the method check: a dealer asking for another tenant is refused even on a wrong method.
 const other = '?tenant_id=tenant-x';
 assert.equal((await run(dealer, 'DELETE', '/admin/v1/tasks' + other)).code, 'permission_denied');
 assert.equal((await run(dealer, 'GET', '/admin/v1/tasks' + other)).code, 'permission_denied');
 assert.equal((await run({id: 'x', role: 'dealer'}, 'DELETE', '/admin/v1/tasks')).code, 'tenant_required');
 assert.deepEqual((await run(dealer, 'GET', '/admin/v1/tasks?tenant_id=tenant-d')).calls, ['migrate', 'listTasks ["tenant-d","",50,null,null,"","",false]']);
 // Query validation order for the read endpoints: limit, offset, statuses, kinds.
 const at = async (query: string, path = '/admin/v1/tasks') => (await run(root, 'GET', path + '?' + query)).code;
 assert.equal(await at('limit=abc&offset=-1&statuses=bad&kinds=!'), 'invalid_pagination');
 assert.equal(await at('limit=1.5'), 'invalid_pagination');
 // Q13/D3 用户 2026-12-28 授权：invalid_offset 改为 invalid_pagination。
 assert.equal(await at('offset=-1&statuses=bad&kinds=!'), 'invalid_pagination');
 assert.equal(await at('offset=1.5'), 'invalid_pagination');
 assert.equal(await at('statuses=bad&kinds=!'), 'invalid_statuses');
 assert.equal(await at('kinds=!'), 'invalid_kinds');
 assert.equal(await at('kinds=turn', '/admin/v1/actions'), 'invalid_kinds', 'kinds only apply to tasks');
 // Q13/D3 用户 2026-12-28 授权（PG15）：limit 只接受 1 至 200 的十进制整数；超出范围、1e2、2.0、纯空白、0、负数都返回 400（原来 0 取 1、超过 200 截为 200、1e2 解析为 100）。空串取 50。
 for (const bad of ['0', '999', '201', '1e2', '2.0', '-5', '%20', '+5', '0x10']) {
  const result = await run(root, 'GET', '/admin/v1/tasks?limit=' + bad);
  assert.deepEqual([result.status, result.code, result.calls], [400, 'invalid_pagination', ['migrate']], 'limit=' + bad);
 }
 assert.deepEqual((await run(root, 'GET', '/admin/v1/tasks?limit=1')).calls, ['migrate', 'listTasks [null,"",1,null,null,"","",false]']);
 assert.deepEqual((await run(root, 'GET', '/admin/v1/tasks?limit=200')).calls, ['migrate', 'listTasks [null,"",200,null,null,"","",false]']);
 assert.deepEqual((await run(root, 'GET', '/admin/v1/tasks?limit=')).calls, ['migrate', 'listTasks [null,"",50,null,null,"","",false]']);
});

test('invitations: operator authorization runs before routing, and only exact method and path pairs are accepted', async () => {
 const calls: string[] = [];
 const service = {
  authorize: (actor: {role: string}) => {
   calls.push('authorize');
   if (actor.role === 'blocked') throw new RuleError('forbidden', 'permission_denied', '无权。');
  },
  list: async (...args: unknown[]) => { calls.push('list ' + JSON.stringify(args.slice(1))); return 'list'; },
  change: async (_actor: unknown, method: string, path: string, id: unknown) => { calls.push('change ' + method + ' ' + path + ' ' + id); return 'change'; },
 };
 const controller = new InvitationsController(service as never);
 const root = '/admin/v1/product/registration-invites';
 const run = async (method: string, path: string, actor = {id: 'a', role: 'superadmin'}) => {
  calls.length = 0;
  const result = await outcome(() => controller.handle({actor, method, path, url: new URL(path, 'http://internal'), body: {}, requestId: 'key-12345678'} as never));
  return {...result, calls: [...calls]};
 };
 assert.deepEqual(await run('GET', root + '/12', {id: 'a', role: 'blocked'}), {status: 403, code: 'permission_denied', name: 'Error', calls: ['authorize']}, 'authorization precedes the not-found decision');
 assert.deepEqual((await run('GET', root)).calls, ['authorize', 'list ["",null,"","",50,null]']);
 assert.deepEqual((await run('POST', root)).calls, ['authorize', 'change POST ' + root + ' undefined']);
 for (const method of ['PATCH', 'DELETE']) assert.deepEqual((await run(method, root + '/12')).calls, ['authorize', 'change ' + method + ' ' + root + '/12 12']);
 // Everything else is 404 "operation does not exist", never 405, and it is raised after authorization.
 for (const [method, path] of [
  ['GET', root + '/'], ['GET', root + '/12'], ['HEAD', root], ['OPTIONS', root], ['PUT', root], ['PATCH', root], ['DELETE', root], ['POST', root + '/12'], ['POST', root + '/'],
  ['PATCH', root + '/12/'], ['PATCH', root + '/012'], ['PATCH', root + '/0'], ['PATCH', root + '/1234567890123456789'], ['PATCH', root + '/abc'], ['PATCH', root.replace('invites', 'Invites') + '/12'],
 ]) {
  const result = await run(method, path);
  assert.deepEqual({status: result.status, code: result.code, calls: result.calls}, {status: 404, code: 'not_found', calls: ['authorize']}, method + ' ' + path);
 }
 assert.deepEqual((await run('PATCH', root + '/123456789012345678')).calls, ['authorize', 'change PATCH ' + root + '/123456789012345678 123456789012345678'], 'up to 18 digits');
});

test('announcements (admin): the path pattern, GET reads, every other method goes to the service which judges it', async () => {
 const calls: string[] = [];
 const service = {
  summary: async (_a: unknown, query: Map<string, string>) => { calls.push('summary ' + [...query].join(',')); return 'summary'; },
  read: async (_a: unknown, id: unknown, query: Map<string, string>) => { calls.push('read ' + id + ' ' + [...query].join(',')); return 'read'; },
  change: async (_a: unknown, method: string, id: unknown, action: unknown, _body: unknown, requestId: unknown) => { calls.push('change ' + method + ' ' + id + ' ' + action + ' ' + requestId); return 'change'; },
 };
 const run = async (method: string, path: string) => {
  calls.length = 0;
  const request = {actor: {id: 'a', role: 'superadmin', tenant_id: null}, method, path: path.split('?')[0], url: new URL(path, 'http://internal'), body: {}, requestId: 'key-12345678'} as AdminRequest;
  assert.ok(announcementPath.test(request.path), path + ' must match the pattern before the handler is called');
  const result = await outcome(() => announcementsAdmin(service as never, request));
  return {...result, calls: [...calls]};
 };
 const base = '/admin/v1/product/announcements';
 assert.deepEqual((await run('GET', base + '?page=2')).calls, ['read undefined page,2']);
 assert.deepEqual((await run('GET', base + '/')).calls, ['read undefined ']);
 assert.deepEqual((await run('GET', base + '/summary?tenant_id=t')).calls, ['summary tenant_id,t']);
 assert.deepEqual((await run('GET', base + '/a1')).calls, ['read a1 ']);
 assert.deepEqual((await run('GET', base + '/a1/')).calls, ['read a1 ']);
 for (const action of ['publish', 'offline', 'schedule', 'unschedule']) {
  const get = await run('GET', base + '/a1/' + action);
  assert.deepEqual({status: get.status, code: get.code, calls: get.calls}, {status: 405, code: 'method_not_allowed', calls: []}, 'GET ' + action);
  assert.deepEqual((await run('POST', base + '/a1/' + action)).calls, ['change POST a1 ' + action + ' key-12345678']);
 }
 assert.equal((await run('GET', base + '/summary/publish')).status, 405, 'summary is an id once an action follows it');
 // The handler does not gate any other method; HEAD and OPTIONS reach the service as writes.
 for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
  assert.deepEqual((await run(method, base)).calls, ['change ' + method + ' undefined undefined key-12345678'], method);
  assert.deepEqual((await run(method, base + '/a1')).calls, ['change ' + method + ' a1 undefined key-12345678'], method);
 }
 // What the pattern accepts: exact lower-case words, optional single trailing slash, no extra segment.
 for (const path of [base, base + '/', base + '/a1', base + '/a1/', base + '/a1/publish/', base + '/summary']) assert.ok(announcementPath.test(path), path);
 for (const path of [base + '/a1/other', base + '/a1/Publish', base + '/a1/publish/x', '/admin/v1/product/Announcements', '/admin/v1/product//announcements', base + '//', base + 'x', '/admin/v1/announcements']) {
  assert.ok(!announcementPath.test(path), path);
 }
});

test('operations admin path table: which method and path pairs the product admin service accepts, and the path it receives', () => {
 const make = (method: string, path: string): LegacyAdminRequest => ({actor: {id: 'a', role: 'superadmin', tenant_id: null}, method, path, url: new URL(path, 'http://internal'), body: {}, requestId: 'key-12345678'} as never);
 // Q13/D3 用户 2026-12-28 授权（T16-2、T13-5）：路径是读路径、写方法表中的路径或专用分支而方法不被接受时，入口表返回 405（带 Allow），这里记为 '405 <Allow>'；路径都不命中仍是 undefined（404）。
 const accepted = (method: string, path: string) => {
  try { return adminRequest(make(method, path))?.path; }
  catch (error) {
   const failure = error as {status?: number; details?: {allow?: string[]}};
   if (failure.status !== 405) throw error;
   return '405 ' + failure.details!.allow!.join(',');
  }
 };
 const prefix = '/admin/v1/product';

 // The prefix is removed and one trailing slash is dropped from the path the service sees.
 assert.equal(accepted('GET', prefix + '/overview'), '/overview');
 assert.equal(accepted('GET', prefix + '/overview/'), '/overview');
 assert.equal(accepted('GET', prefix + '/reviews/r1'), '/reviews/r1');
 assert.equal(accepted('GET', prefix + '/reviews/r1/x'), '/reviews/r1/x');
 assert.equal(accepted('GET', prefix + '/reviews/r1/x/y'), undefined, 'at most two further segments');
 assert.equal(accepted('GET', prefix + '/data-statistics/overview'), '/data-statistics/overview');
 assert.equal(accepted('GET', prefix + '/data-statistics/other'), undefined);
 assert.equal(accepted('GET', prefix + '/model-usage'), '/model-usage');
 assert.equal(accepted('GET', prefix + '/model-usage/summary'), '/model-usage/summary');
 assert.equal(accepted('GET', prefix + '/tickets/t1/assets/a1'), '/tickets/t1/assets/a1');
 assert.equal(accepted('GET', prefix), undefined, 'the bare product root is not a route');
 assert.equal(accepted('GET', prefix + '/'), undefined);
 // Case and slash variants that the dispatcher forwards here are rejected, so the dispatcher answers 404.
 assert.equal(accepted('GET', '/admin/v1/Product/overview'), undefined);
 assert.equal(accepted('GET', prefix + '//overview'), undefined);
 assert.equal(accepted('GET', prefix + '/Overview'), undefined);
 assert.equal(accepted('GET', prefix + '/overviewx'), undefined);
 assert.equal(accepted('GET', prefix + '/unknown'), undefined);
 assert.equal(accepted('GET', prefix + '/productivity'), undefined);

 // Method gate: reads are GET only. Q13/D3 用户 2026-12-28 授权（T13-5）：HEAD、OPTIONS、PUT、POST 等落在读路径上时由 404 改为 405（Allow: GET）；路径都不命中仍是 404。
 for (const method of ['HEAD', 'OPTIONS', 'PUT', 'DELETE', 'TRACE', 'get', 'POST']) assert.equal(accepted(method, prefix + '/overview'), '405 GET', method);
 assert.equal(accepted('POST', prefix + '/reviews/r1/decision'), '/reviews/r1/decision');
 assert.equal(accepted('PATCH', prefix + '/reviews/r1/decision/'), '/reviews/r1/decision');
 assert.equal(accepted('GET', prefix + '/reviews/r1/decision'), '/reviews/r1/decision', 'a read pattern with two extra segments also accepts this GET');
 assert.equal(accepted('PUT', prefix + '/reviews/r1/decision'), '405 GET,POST,PATCH', 'a decision path knows its methods, so PUT is 405 (Q13/D3)');
 assert.equal(accepted('POST', prefix + '/earnings/e1/settle'), '/earnings/e1/settle');
 assert.equal(accepted('PATCH', prefix + '/dashboard/settings'), '/dashboard/settings');
 assert.equal(accepted('POST', prefix + '/dashboard/settings'), '405 GET,PATCH', 'settings are changed with PATCH only (Q13/D3 T16-2)');
 assert.equal(accepted('POST', prefix + '/dashboard/other'), '405 GET');
 assert.equal(accepted('POST', prefix + '/prices'), '/prices');
 assert.equal(accepted('PATCH', prefix + '/activities/a1'), '/activities/a1');
 assert.equal(accepted('POST', prefix + '/activities/a1'), '405 GET,PATCH', 'a single activity is changed with PATCH only (Q13/D3 T16-2)');
 // DELETE is accepted for account removal only, and not for the reserved account names.
 assert.equal(accepted('DELETE', prefix + '/accounts/a1'), '/accounts/a1');
 // Q13/D3 用户 2026-12-28 授权：保留名的 DELETE 原为 404，现在路径在写方法表中，返回 405。
 assert.equal(accepted('DELETE', prefix + '/accounts/create'), '405 GET,PATCH');
 assert.equal(accepted('DELETE', prefix + '/accounts/export'), '405 GET,PATCH');
 assert.equal(accepted('DELETE', prefix + '/accounts/batch-suspend'), '405 GET,POST');
 assert.equal(accepted('DELETE', prefix + '/accounts/a1/'), '/accounts/a1');
 assert.equal(accepted('DELETE', prefix + '/reviews/r1'), '405 GET');
 // CDK has its own table.
 assert.equal(accepted('GET', prefix + '/cdk'), '/cdk');
 assert.equal(accepted('GET', prefix + '/cdk/export'), '/cdk/export');
 assert.equal(accepted('GET', prefix + '/cdk/c1/claims'), '/cdk/c1/claims');
 assert.equal(accepted('GET', prefix + '/cdk/c1'), undefined);
 assert.equal(accepted('POST', prefix + '/cdk'), '/cdk');
 assert.equal(accepted('PATCH', prefix + '/cdk/'), '405 GET,POST', 'PATCH /cdk is no longer a create (Q13/D3 T16-2)');
 assert.equal(accepted('POST', prefix + '/cdk/c1/revoke'), '/cdk/c1/revoke');
 assert.equal(accepted('POST', prefix + '/cdk/c1'), undefined);
 assert.equal(accepted('DELETE', prefix + '/cdk'), '405 GET,POST');
 assert.equal(accepted('HEAD', prefix + '/cdk'), '405 GET,POST');
 // Credit grants: only the receipt read by operation id is a product admin route.
 assert.equal(accepted('GET', prefix + '/accounts/a1/credit-grants/op1'), '/accounts/a1/credit-grants/op1');
 assert.equal(accepted('GET', prefix + '/accounts/a1/credit-grants'), undefined);
 assert.equal(accepted('POST', prefix + '/accounts/a1/credit-grants'), undefined);
 assert.equal(accepted('POST', prefix + '/accounts/a1/credit-grants/op1'), '405 GET');
 // Special entries.
 assert.equal(accepted('POST', prefix + '/security-audit-links'), '/security-audit-links');
 assert.equal(accepted('GET', prefix + '/security-audit-links'), '405 POST');
 assert.equal(accepted('GET', prefix + '/invite-policy/records'), '/invite-policy/records');
 assert.equal(accepted('POST', prefix + '/invite-policy/records'), '/invite-policy/records');
 assert.equal(accepted('PATCH', prefix + '/invite-policy/records'), '405 GET,POST');
 // Credit orders arrive on an internal path that is not rewritten, and only when the raw path is exact.
 assert.equal(accepted('POST', '/internal/v1/credit-grant-orders/execute'), '/internal/v1/credit-grant-orders/execute');
 assert.equal(accepted('POST', '/internal/v1/credit-grant-orders/receipt'), '/internal/v1/credit-grant-orders/receipt');
 assert.equal(accepted('POST', '/internal/v1/credit-grant-orders/execute/'), undefined);
 assert.equal(accepted('GET', '/internal/v1/credit-grant-orders/execute'), undefined);
 assert.equal(accepted('POST', '/internal/v1/credit-grant-orders/other'), undefined);
});
