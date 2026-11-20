import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.ts';
import {freePort,nginxProxy,tlsRequest} from './helpers/nginx.ts';

test('Nginx balances user submissions and internal decisions across two Client listeners with separate Business storage',async t=>{
  const f=await endpointFixture(t,'case-nginx',{caseArchive:true,createTestDatabase:localCaseDatabase,
    separateAdminDatabase:true,secondAdminPeer:true});
  const internalPort=await freePort(),publicPort=await freePort();
  const proxy=await nginxProxy(f.clientBases,publicPort,undefined,{port:internalPort,upstreams:[f.reviewPeer.origin,f.secondClientOrigin]});
  t.after(()=>proxy.close());
  f.reviewPeer.origin='http://127.0.0.1:'+internalPort;
  async function user(method:string,path:string,body:unknown,key=randomUUID()){
    const r=await tlsRequest(proxy.base,'/webapp2/api/v1/'+path,proxy.ca,method,body,{Authorization:'Bearer '+f.token('alice'),'Idempotency-Key':key,Origin:f.base});
    assert.equal(r.status,200);return r.body;
  }
  const work=await user('POST','works',{kind:'character',name:'负载分流存档',content:{identity:'角色',opening:'开场'}});
  const key=randomUUID(),input={work_id:work.id,visibility:'public'};
  const first=await user('POST','publications',input,key);
  const again=await user('POST','publications',input,key);
  assert.equal(again.review_id,first.review_id);
  const reqKey=randomUUID();
  for(let i=0;i<2;i++) {
    await f.call('POST','/admin/v1/product/reviews/'+first.review_id+'/decision',{status:'approved',age_rating:'general'},
      {key:reqKey,actor:'dealer',route:'/admin/v1/product/reviews/:id/decision'});
  }
  const review=await f.adminServer.business.db.query("SELECT status,evidence FROM business_archive.case_files WHERE domain='review' AND case_id=$1",[first.review_id]);
  assert.equal(review.rowCount,1);assert.equal(review.rows[0].status,'approved');assert.equal(review.rows[0].evidence.snapshot.name,'负载分流存档');
  assert.equal((await f.db.query("SELECT count(*)::int n FROM product_events WHERE resource_id=$1 AND kind='work_reviewed'",[first.review_id])).rows[0].n,1);
  const lines=proxy.logs().trim().split('\n');
  const upstreams=(pattern:RegExp)=>new Set(lines.filter(x=>pattern.test(x)).map(x=>x.split(' ').at(-1)));
  assert.equal(upstreams(/POST \/api\/v1\/publications 200/).size,2);
  assert.equal(upstreams(/\/internal\/v1\/publication-reviews\/[^ ]+\/decision 200/).size,2);
});
