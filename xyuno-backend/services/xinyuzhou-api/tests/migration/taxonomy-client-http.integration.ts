import test from 'node:test';
import assert from 'node:assert/strict';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { localCaseDatabase } from '../helpers/case-split-postgres.js';

test('authenticated Client HTTP taxonomy endpoint reads Business service and denies anonymous and invalid options',async t=>{
 const before=process.env.XYUNO_SPLIT_ENDPOINTS;process.env.XYUNO_SPLIT_ENDPOINTS='1';
 t.after(()=>{if(before===undefined)delete process.env.XYUNO_SPLIT_ENDPOINTS;else process.env.XYUNO_SPLIT_ENDPOINTS=before;});
 const f=await endpointFixture(t,'taxonomy_http',{createTestDatabase:localCaseDatabase,caseArchive:true,separateAdminDatabase:true});
 const query='/api/v1/taxonomy?scope=character&surface=create&kind=category';
 const options=await f.call('GET',query,undefined,{actor:'alice'});
 assert.equal(options.items.length,4);assert(options.items.every((item:{scope:string;aliases?:string[]})=>item.scope==='character'&&!Object.hasOwn(item,'aliases')));
 await f.call('GET',query,undefined,{actor:null,status:401});
 await f.call('GET',query+'&include_disabled=true',undefined,{actor:'alice',status:400,code:'invalid_query'});
 await f.call('POST',query,{}, {actor:'alice',status:405,code:'method_not_allowed'});
 const story=await f.call('GET','/api/v1/taxonomy?scope=story&surface=discover&kind=category',undefined,{actor:'alice'});
 assert.equal(story.items.length,0);
 assert(f.upstreamCalls.some((call:{path:string})=>call.path==='/gateway/v1/identity'));
});
