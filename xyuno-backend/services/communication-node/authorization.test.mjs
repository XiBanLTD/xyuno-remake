import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compileAuthorization,authorizedApi} from './config.mjs'
const rules=compileAuthorization({rules:[
  {id:'accounts.detail',methods:['GET'],path:'/internal/v1/business-admin/product/accounts/:id'},
  {id:'accounts.update',methods:['PATCH','DELETE'],path:'/internal/v1/business-admin/product/accounts/:id'},
  {id:'ingest.entities',methods:['POST'],path:'/internal/v1/ingest/entities'},
  {id:'case.results',methods:['GET'],path:'/internal/v1/case-results/:domain/:case_id'},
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
  assert.equal(ok('POST','/internal/v1/ingest/metrics'),false,'a path that is not listed')
  assert.equal(ok('GET','/internal/v1/case-results/review/case-1'),true)
  assert.equal(ok('GET','/internal/v1/case-results/review'),false)
})
test('an empty list refuses every API',()=>{
  assert.equal(authorizedApi(compileAuthorization({rules:[]}),'POST','/internal/v1/ingest/entities'),false)
})
test('malformed authorization is rejected rather than ignored',()=>{
  const bad=[undefined,null,[],{},{rules:'x'},{rules:[],extra:1},{rules:[{id:'A',methods:['GET'],path:'/internal/v1/x'}]},
    {rules:[{id:'a.b',methods:[],path:'/internal/v1/x'}]},{rules:[{id:'a.b',methods:['TRACE'],path:'/internal/v1/x'}]},
    {rules:[{id:'a.b',methods:['GET'],path:'/api/v1/x'}]},{rules:[{id:'a.b',methods:['GET'],path:'/internal/v1/../x'}]},
    {rules:[{id:'a.b',methods:['GET'],path:'/internal/v1/x/'}]},{rules:[{id:'a.b',methods:['GET'],path:'/internal/v1/x?y'}]},
    {rules:[{id:'a.b',methods:['GET'],path:'/internal/v1/x',extra:1}]},
    {rules:[{id:'a.b',methods:['GET'],path:'/internal/v1/x'},{id:'a.b',methods:['POST'],path:'/internal/v1/y'}]}]
  for(const value of bad) assert.throws(()=>compileAuthorization(value),undefined,JSON.stringify(value))
})
