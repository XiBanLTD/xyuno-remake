import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compileAuthorization,authorizedApi} from './config.mjs'
const rules=compileAuthorization({rules:[
  {id:'accounts.detail',methods:['GET'],path:'/internal/v1/business-admin/product/accounts/:id',allowed:true},
  {id:'accounts.update',methods:['PATCH','DELETE'],path:'/internal/v1/business-admin/product/accounts/:id',allowed:true},
  {id:'accounts.export',methods:['GET'],path:'/internal/v1/business-admin/product/accounts/export',allowed:false},
  {id:'ingest.entities',methods:['POST'],path:'/internal/v1/ingest/entities',allowed:true},
  {id:'ingest.metrics',methods:['POST'],path:'/internal/v1/ingest/metrics',allowed:false},
  {id:'case.generation-results',methods:['POST'],path:'/internal/v1/generation-reviews/case-results',allowed:false},
  {id:'case.results',methods:['GET'],path:'/internal/v1/case-results/:domain/:case_id',allowed:true},
]})
test('without api authorization the existing path allowlist is unchanged',()=>{
  assert.equal(authorizedApi(undefined,'POST','/internal/v1/anything'),true)
})
test('a rule authorizes only its method and path; parameters match one segment; the query is ignored',()=>{
  const ok=(method,url)=>authorizedApi(rules,method,url)
  assert.equal(ok('GET','/internal/v1/business-admin/product/accounts/u1'),true)
  assert.equal(ok('GET','/internal/v1/business-admin/product/accounts/u1?x=1'),true)
  assert.equal(ok('HEAD','/internal/v1/business-admin/product/accounts/u1'),true,'HEAD follows GET')
  assert.equal(ok('PATCH','/internal/v1/business-admin/product/accounts/u1'),true)
  assert.equal(ok('POST','/internal/v1/business-admin/product/accounts/u1'),false,'another method of a known path')
  assert.equal(ok('GET','/internal/v1/business-admin/product/accounts'),false,'a parameter needs a segment')
  assert.equal(ok('GET','/internal/v1/business-admin/product/accounts/u1/sk'),false,'a parameter is one segment')
  assert.equal(ok('GET','/internal/v1/business-admin/product/accountsXu1'),false)
  assert.equal(ok('POST','/internal/v1/ingest/entities'),true)
  assert.equal(ok('POST','/internal/v1/ingest/metrics'),false,'a listed API that is not allowed')
  assert.equal(ok('POST','/internal/v1/ingest/checkpoints'),false,'a path that is not listed')
  assert.equal(ok('GET','/internal/v1/case-results/review/case-1'),true)
  assert.equal(ok('GET','/internal/v1/case-results/review'),false)
  assert.equal(ok('POST','/internal/v1/generation-reviews/case-results'),false)
})
test('the most specific rule decides, so a literal path is judged apart from a parameter path',()=>{
  assert.equal(authorizedApi(rules,'GET','/internal/v1/business-admin/product/accounts/export'),false,'export is refused although /accounts/:id is allowed')
  assert.equal(authorizedApi(rules,'GET','/internal/v1/business-admin/product/accounts/exportx'),true)
  const flipped=compileAuthorization({rules:[
    {id:'a.detail',methods:['GET'],path:'/internal/v1/x/:id',allowed:false},{id:'a.export',methods:['GET'],path:'/internal/v1/x/export',allowed:true}]})
  assert.equal(authorizedApi(flipped,'GET','/internal/v1/x/export'),true)
  assert.equal(authorizedApi(flipped,'GET','/internal/v1/x/7'),false)
})
test('an empty list refuses every API',()=>{
  assert.equal(authorizedApi(compileAuthorization({rules:[]}),'POST','/internal/v1/ingest/entities'),false)
})
test('malformed authorization is rejected rather than ignored',()=>{
  const rule=(over={})=>({id:'a.b',methods:['GET'],path:'/internal/v1/x',allowed:true,...over})
  const bad=[undefined,null,[],{},{rules:'x'},{rules:[],extra:1},{rules:[rule({id:'A'})]},{rules:[rule({methods:[]})]},{rules:[rule({methods:['TRACE']})]},
    {rules:[rule({path:'/api/v1/x'})]},{rules:[rule({path:'/internal/v1/../x'})]},{rules:[rule({path:'/internal/v1/x/'})]},{rules:[rule({path:'/internal/v1/x?y'})]},
    {rules:[rule({extra:1})]},{rules:[rule({allowed:undefined})]},{rules:[rule({allowed:'yes'})]},
    {rules:[rule(),rule({methods:['POST'],path:'/internal/v1/y'})]}]
  for(const value of bad) assert.throws(()=>compileAuthorization(value),undefined,JSON.stringify(value))
})
