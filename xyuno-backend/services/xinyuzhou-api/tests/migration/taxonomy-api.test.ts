import { accessLogPaths } from '../../src/api/middleware/access-log-paths.js';
import { ownsHttpPath } from '../../src/api/route-policy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { TaxonomyService } from '../../src/business/taxonomy/service.js';
import { taxonomyAdmin, taxonomyQuery, registerTaxonomy } from '../../src/api/taxonomy.js';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { taxonomyReader, taxonomySnapshotReader } from '../../src/infrastructure/taxonomy/http.js';
import { authorizedByRules, compileRules } from '../../src/api/direct-authorization.js';
import { serviceApiRules } from '../../src/shared/service-apis.js';
test('options query rejects ambiguous, unknown and missing visibility filters', () => {
    for (const query of ['', 'surface=create', 'surface=discover&scope=all', 'surface=create&scope=character&include_disabled=true', 'surface=create&scope=character&kind=tag&kind=category']) assert.throws(() => taxonomyQuery(new URLSearchParams(query), true));
    assert.deepEqual(taxonomyQuery(new URLSearchParams('surface=create&scope=character&kind=category'), true), {surface:'create',scope:'character',kind:'category'});
});
test('admin retains body revision and original operation key', async () => {
    let call: unknown[] = [];
    const service = {save:async (...args:unknown[])=>{call=args;return {id:'term'};}} as unknown as TaxonomyService;
    const actor={id:'root',role:'superadmin'},body={revision:4,name:'未来'};
    const result=await taxonomyAdmin(service,{actor,body,requestId:'same-original-key',method:'PATCH',path:'/admin/v1/product/taxonomy/term',url:new URL('http://localhost/admin/v1/product/taxonomy/term')});
    assert.deepEqual(result,{item:{id:'term'}});assert.deepEqual(call,[actor,body,'same-original-key','term']);
});
test('options and resolver snapshot require separate communication authorizations', () => {
    const rules=compileRules(serviceApiRules('client-to-business',['c2b.taxonomy.read']));
    assert.equal(authorizedByRules(rules,'GET','/internal/v1/taxonomy'),true);
    assert.equal(authorizedByRules(rules,'GET','/internal/v1/taxonomy/snapshot'),false);
    assert.equal(authorizedByRules(rules,'POST','/internal/v1/taxonomy'),false);
});
test('internal transport authenticates and distinguishes visible options from complete snapshot', async () => {
    const token='isolated-taxonomy-service-token-12345';
    const service={forClient:async()=>({items:[{id:'visible',enabled:true,aliases:['内部别名']}],total:1}),list:async()=>({items:[{id:'visible',enabled:true},{id:'disabled',enabled:false,aliases:['旧名']}],total:2})} as unknown as TaxonomyService;
    const server=caseListener(token,async()=>{},app=>registerTaxonomy(app,service,async()=>{}));
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
    try {
        const unauthorized=await fetch(origin+'/internal/v1/taxonomy?surface=create&scope=character');
        assert.equal(unauthorized.status,401);await unauthorized.body?.cancel();
        const peer={origin,token};
        const options=await taxonomyReader(peer)(new URLSearchParams('surface=create&scope=character')) as {items:unknown[]};
        assert.equal(options.items.length,1);assert.equal(Object.hasOwn(options.items[0] as object,'aliases'),false);
        const snapshot=await taxonomySnapshotReader(peer)();
        assert.equal(snapshot.length,2);assert.deepEqual(snapshot[1]!.aliases,['旧名']);
        await assert.rejects(taxonomyReader()(new URLSearchParams()),{code:'taxonomy_unavailable'});
    } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); }
});

test('taxonomy endpoints have sanitized monitoring labels and correct public ownership',()=>{
 for(const path of ['/api/v1/taxonomy','/admin/v1/product/taxonomy','/admin/v1/product/taxonomy/:id','/internal/v1/taxonomy','/internal/v1/taxonomy/snapshot'])assert(accessLogPaths.includes(path));
 assert(ownsHttpPath('client','/api/v1/taxonomy'));
 assert(!ownsHttpPath('business-admin','/api/v1/taxonomy'));
 assert(ownsHttpPath('business-admin','/admin/v1/product/taxonomy'));
 assert(!ownsHttpPath('client','/admin/v1/product/taxonomy'));
});

test('admin rejects write query and applies the supported visibility and disabled read filters',async()=>{
 const actor={id:'root',role:'superadmin'};
 const service=new TaxonomyService({transaction:async(_write,run)=>run({list:async()=>[
  {id:'visible',kind:'tag',scope:'all',enabled:true,create_visible:true,discover_visible:false,create_order:1,discover_order:1},
  {id:'disabled',kind:'tag',scope:'all',enabled:false,create_visible:true,discover_visible:true,create_order:2,discover_order:2},
 ]} as never)});
 const base={actor,body:{},requestId:'original-operation',path:'/admin/v1/product/taxonomy'};
 for(const method of ['POST','PATCH'])await assert.rejects(taxonomyAdmin(service,{...base,method,path:base.path+(method==='PATCH'?'/visible':''),url:new URL('http://localhost'+base.path+'?kind=tag')}),{code:'invalid_query'});
 const read=async(query:string)=>taxonomyAdmin(service,{...base,method:'GET',url:new URL('http://localhost'+base.path+query)}) as Promise<{items:{id:string}[]}>;
 assert.deepEqual((await read('?surface=create&include_disabled=false')).items.map(r=>r.id),['visible']);
 assert.deepEqual((await read('?surface=discover')).items.map(r=>r.id),['disabled']);
 assert.equal((await read('?surface=discover&include_disabled=false')).items.length,0);
});
