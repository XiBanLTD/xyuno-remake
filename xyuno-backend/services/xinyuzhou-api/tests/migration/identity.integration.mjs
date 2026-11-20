import test from 'node:test';
import assert from 'node:assert/strict';
import { domainFixture } from '../helpers/domain-fixture.mjs';
import { IdentityService, IdentityFailure } from '../../src/business/auth/identity.js';
import { PgIdentityUnitOfWork } from '../../src/data/repositories/identity.js';
test('identity binding keeps stable ownership, per-request upstream verification and concurrent first use', async t => {
  const {db} = await domainFixture(t, 'identity_migration');
  let subject={tenant_id:'fixture',user_id:'alice',token_id:'key1',application_id:'app1',scopes:['history:read']}, calls=0;
  const identity = new IdentityService(new PgIdentityUnitOfWork(db), {identify:async()=>{calls++;return {kind:'identity',value:subject};}});
  const results = await Promise.all(Array.from({length:12},()=>identity.authenticate('Bearer sk-test-identity')));
  assert.equal(new Set(results.map(x=>x.id)).size,1);
  assert.equal(calls,12);
  assert.equal((await db.query('SELECT count(*)::int n FROM accounts')).rows[0].n,1);
  assert.equal((await db.query('SELECT count(*)::int n FROM account_tokens')).rows[0].n,1);
  assert.equal(results[0].applicationId,'app1');
  await db.query("UPDATE account_tokens SET last_seen_at=now()-interval '1 hour'");
  const before=(await db.query('SELECT last_seen_at FROM account_tokens')).rows[0].last_seen_at;
  await identity.authenticate('Bearer sk-test-identity');
  assert.ok((await db.query('SELECT last_seen_at FROM account_tokens')).rows[0].last_seen_at>before);
  subject={...subject,user_id:'bob'};
  await assert.rejects(identity.authenticate('Bearer sk-test-identity'),{code:'token_identity_changed',reason:'conflict'});
  assert.equal((await db.query('SELECT count(*)::int n FROM accounts')).rows[0].n,1);
  subject={...subject,application_id:undefined};
  await assert.rejects(identity.authenticate('Bearer sk-test-identity'),{code:'identity_unavailable'});
  await assert.rejects(identity.authenticate('bad'),{code:'invalid_api_key'});
  for(const kind of ['busy','unavailable','expired','unauthorized','forbidden']) {
    const service=new IdentityService(new PgIdentityUnitOfWork(db),{identify:async()=>({kind})});
    await assert.rejects(service.authenticate('Bearer sk-test-identity'),error=>error instanceof IdentityFailure);
  }
});
