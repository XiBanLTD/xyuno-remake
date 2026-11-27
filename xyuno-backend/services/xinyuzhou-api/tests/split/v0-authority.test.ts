import test from 'node:test';
import assert from 'node:assert/strict';
import {LegacyCreatorPeer} from '../../src/infrastructure/v0/creator-peer.ts';
import {maySuspendAccounts} from '../../src/business/cases/workflow-access.ts';

test('verified legacy full-access admin retains report suspend while v1 admin has no implicit grant',async()=>{
 const real=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({id:'old-admin',role:'admin',tenant_id:'old-tenant'});
 try{
  const actor=await new LegacyCreatorPeer('http://local.invalid','http://management.invalid','Bearer test').actor();
  assert.equal(actor.id,'old-admin');assert.equal(actor.tenant_id,'old-tenant');assert.equal(maySuspendAccounts(actor),true);
  assert.equal(maySuspendAccounts({id:'v1-admin',role:'admin',tenant_id:'v1-tenant'}),false);
 }finally{globalThis.fetch=real;}
});
test('legacy authority adapter refuses restricted review-ticket operators before granting report capabilities',async()=>{
 const real=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({id:'restricted',role:'admin',tenant_id:'old-tenant',access:'review_tickets'});
 try{await assert.rejects(new LegacyCreatorPeer('http://local.invalid','http://management.invalid','Bearer test').actor(),{code:'legacy_permission_denied'});}
 finally{globalThis.fetch=real;}
});
