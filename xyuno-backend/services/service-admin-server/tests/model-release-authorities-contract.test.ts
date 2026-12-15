import test from 'node:test';
import assert from 'node:assert/strict';
import {configuredModelReleaseReferences} from '../src/infrastructure/model-release-references.js';
import {adminListener} from '../node_modules/xinyuzhou-api/src/api/review-http.js';
import {caseListener} from '../node_modules/xinyuzhou-api/src/api/cases/archive-listener.js';
import {registerModeration} from '../node_modules/xinyuzhou-api/src/api/security-audit/moderation.js';
import {ModerationService} from '../node_modules/xinyuzhou-api/src/business/moderation/service.js';
import {BillingUseCase} from '../node_modules/xinyuzhou-api/src/business/billing/service.js';
import type {BillingUnit} from '../node_modules/xinyuzhou-api/src/business/ports/billing.js';

test('Platform validates real authenticated Client and Business release contracts',async()=>{
 const price={model:'m',mode:'free',enabled:true,revision:1,unit_price:0,input_price:0,output_price:0,max_charge:0};
 const billing=new BillingUseCase({read:{prices:async()=>[price]}} as unknown as BillingUnit);
 let configured=true;
 const moderation=new ModerationService([{ref:'g',mode:'enforce'},{ref:'off',mode:'off'}],{configured:()=>configured,check:async()=>{throw Error('unexpected detection');}},{save:async()=>{}});
 const priceToken='price-contract-token-12345678901234567890',policyToken='policy-contract-token-12345678901234567890';
 const client=adminListener(priceToken,async()=>{throw Error('unexpected delegation');},false,undefined,undefined,undefined,undefined,(model,ref)=>billing.releasePrice(model,ref));
 const business=caseListener(policyToken,async()=>{},app=>registerModeration(app,moderation,async()=>{}));
 try{
  await Promise.all([client,business].map(server=>new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))));
  const base=(server:typeof client)=>`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const env={MODEL_PRICE_AUTHORITY_URL:base(client),MODEL_PRICE_AUTHORITY_TOKEN:priceToken,MODEL_GUARDRAIL_AUTHORITY_URL:base(business),MODEL_GUARDRAIL_AUTHORITY_TOKEN:policyToken};
  const check=configuredModelReleaseReferences(env),model={id:'m',pricing_ref:'price:m:1',guardrail_policy_ref:'g'};
  await check(model);
  Object.assign(price,{mode:'tokens',input_price:10,max_charge:100}); await check(model);
  price.enabled=false; await assert.rejects(check(model)); price.enabled=true;
  await assert.rejects(check({...model,pricing_ref:'price:m:2'}));
  await assert.rejects(check({...model,guardrail_policy_ref:'off'}));
  configured=false; await assert.rejects(check(model)); configured=true;
  await assert.rejects(configuredModelReleaseReferences({...env,MODEL_PRICE_AUTHORITY_TOKEN:'wrong'})(model));
  await assert.rejects(configuredModelReleaseReferences({...env,MODEL_GUARDRAIL_AUTHORITY_TOKEN:'wrong'})(model));
 }finally{
  await Promise.all([client,business].map(server=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})));
 }
});
