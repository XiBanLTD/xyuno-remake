import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createXinyuzhouServer } from '../../src/runtime/server.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

test('compiled Express server preserves boot, account, works and conversation resource flows on Drizzle', async t => {
  const pg = temporaryPostgres();
  const dir = mkdtempSync(join(tmpdir(), 'xyuno-server-migration-'));
  const credentialFile = join(dir, 'service.token');
  writeFileSync(credentialFile, 'a'.repeat(64), { mode: 0o600 });
  const gateway = http.createServer((req, res) => {
    if (req.url === '/gateway/v1/identity') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tenant_id: 'test-tenant', user_id: 'alice', token_id: 'key-alice', application_id: '', scopes: ['history:read', 'history:write', 'chat:text'] }));
    } else { res.writeHead(404); res.end('{}'); }
  });
  let server;
  t.after(async () => {
    if (server) {
      // Existing sampler lifecycle issue is not changed by this migration.
      clearInterval(server.business.product.dashboardSampler);
      await close(server); await server.businessClosed;
    }
    await close(gateway); pg.close(); rmSync(dir, { recursive: true, force: true });
  });
  const upstream = await listen(gateway);
  server = createXinyuzhouServer({ config: { postgres: pg.config, upstream, management: upstream, credentialFile, legacyMode: 'none' }, schema: 'http_migration', assetStorage: null, inference: {budget:async()=>({budget:12000,promptBudget:10000,inputBudget:4000,applicationCharacters:0,unit:'utf16',measure:value=>value.length}), generate:async()=>({text:'隔离回复'}), cancel:async()=>{}} });
  await server.business.ready;
  const root = await listen(server);
  const call = async (path, method = 'GET', body, key = 'request-default') => {
    const response = await fetch(root + path, { method, headers: { Authorization: 'Bearer sk-test-alice', 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await call('/readyz')).status, 200);
  const created = await call('/api/v1/personas', 'POST', { name: '自设' }, 'create-persona');
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.name, '自设');
  const replay = await call('/api/v1/personas', 'POST', { name: '自设' }, 'create-persona');
  assert.deepEqual(replay, created);
  assert.equal((await call('/api/v1/personas')).body.items.length, 1);
  const conflict = await call(`/api/v1/personas/${created.body.id}`, 'PATCH', { revision: 9, name: 'bad' }, 'update-conflict');
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'revision_conflict');
  const updated = await call(`/api/v1/personas/${created.body.id}`, 'PATCH', { revision: 0, name: '更新' }, 'update-persona');
  assert.equal(updated.status, 200); assert.equal(updated.body.revision, 1);
  const deleted = await call(`/api/v1/personas/${created.body.id}`, 'DELETE', { revision: 1 }, 'delete-persona');
  assert.equal(deleted.body.deleted, true);
  assert.equal((await call(`/api/v1/personas/${created.body.id}`)).status, 404);
  const me = await call('/api/v1/me');
  assert.equal(me.body.phone, null);
  assert.equal(me.body.email, null);
  assert.equal(me.body.upstream_user_id, 'alice');
  const patchPhone = (phone, revision, key) => call('/api/v1/me/preferences', 'PATCH', {phone, revision}, key);
  assert.equal((await patchPhone('invalid', me.body.revision, 'invalid-phone')).status, 400);
  const set = await patchPhone('+8613800000000', me.body.revision, 'set-phone');
  assert.equal(set.status, 200);
  assert.deepEqual(await patchPhone('+8613800000000', me.body.revision, 'set-phone'), set);
  assert.equal((await patchPhone(null, me.body.revision, 'stale-phone')).status, 409);
  const saved = await call('/api/v1/me');
  assert.equal(saved.body.phone, '+8613800000000');
  assert.equal(saved.body.display.phone, undefined);
  const cleared = await patchPhone(null, saved.body.revision, 'clear-phone');
  assert.equal(cleared.status, 200);
  assert.equal((await call('/api/v1/me')).body.phone, null);
  const preferences = await call('/api/v1/me/preferences', 'PATCH', { revision: cleared.body.revision, display: { name: '迁移账号' }, preferences: { player: { gender: 'female' } } }, 'update-preferences');
  assert.equal(preferences.status, 200, JSON.stringify(preferences.body));
  assert.equal(preferences.body.display.name, '迁移账号');
  const settings = await call('/api/v1/profile/settings', 'PATCH', { revision: preferences.body.revision, injection_enabled: false }, 'update-settings');
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
  const profile = await call('/api/v1/profile');
  assert.equal(profile.body.settings.injection_enabled, false);
  assert.equal(profile.body.revision, settings.body.revision);
  assert.deepEqual(profile.body.facts, []);

  const work = await call('/api/v1/works', 'POST', {kind:'character',name:'HTTP角色',content:{identity:'身份',opening:'开场'}}, 'http-work');
  assert.equal(work.status,200,JSON.stringify(work.body));
  assert.equal((await call('/api/v1/works?limit=1')).body.items[0].id,work.body.id);
  assert.equal((await call(`/api/v1/works/${work.body.id}`)).body.name,'HTTP角色');
  const publication=await call('/api/v1/publications','POST',{work_id:work.body.id,visibility:'private'},'http-publish');
  assert.equal(publication.status,200,JSON.stringify(publication.body));
  assert.equal((await call('/api/v1/publications')).body.items[0].id,publication.body.id);
  const withdrawn=await call(`/api/v1/publications/${publication.body.id}`,'DELETE',{revision:0},'http-withdraw');
  assert.equal(withdrawn.body.withdrawn,true);
  const conversation=await call('/api/v1/conversations','POST',{work_id:work.body.id},'http-conversation');
  assert.equal(conversation.status,200,JSON.stringify(conversation.body));
  const path=`/api/v1/conversations/${conversation.body.id}`;
  assert.equal((await call('/api/v1/conversations')).body.items[0].id,conversation.body.id);
  assert.equal((await call(path)).body.id,conversation.body.id);
  assert.equal((await call(path+'/messages')).body.items[0].content,'开场');
  assert.equal((await call(path+'/view?candidates=latest')).body.conversation.id,conversation.body.id);
  assert.equal((await call(path+'/view?candidates=invalid')).body.error.code,'invalid_field');
  assert.equal((await call(path+'/messages?after_seq=0&before_seq=2')).status,400);
  assert.deepEqual((await call(path+'/summaries')).body,{text:'',covered_through_seq:0,revision:0});
  const diagnostic=await call(path+'/context');assert.equal(diagnostic.status,200,JSON.stringify(diagnostic.body));assert.equal(diagnostic.body.history_messages,1);assert.equal(diagnostic.body.limits.total,12000);
  const memory=await call(path+'/memories','POST',{text:'HTTP记忆'},'http-memory');
  assert.equal(memory.status,200,JSON.stringify(memory.body));
  assert.equal((await call(path+'/memories')).body.items[0].id,memory.body.id);
  const save=await call(path+'/saves','POST',{revision:1,name:'HTTP存档'},'http-save');
  assert.equal(save.status,200,JSON.stringify(save.body));
  const state=await call(path+'/state','GET');
  const updatedState=await call(path+'/state','PATCH',{revision:state.body.revision,data:{notes:'修改后'}},'http-state');
  assert.equal(updatedState.status,200,JSON.stringify(updatedState.body));
  const restored=await call(path+`/saves/${save.body.id}/restore`,'POST',{revision:2},'http-restore');
  assert.equal(restored.status,200,JSON.stringify(restored.body));
  assert.equal(restored.body.revision,3);
  assert.equal((await call(path+'/state')).body.data.notes,undefined);
  assert.equal((await call(path+'/unknown')).status,404);
  const deletedSave=await call(path+`/saves/${save.body.id}`,'DELETE',{revision:3},'http-delete-save');
  assert.equal(deletedSave.status,200,JSON.stringify(deletedSave.body));
  const removed=await call(path,'DELETE',{revision:4},'http-delete-conversation');
  assert.equal(removed.status,200,JSON.stringify(removed.body));
  assert.equal((await call(path)).status,404);

});
