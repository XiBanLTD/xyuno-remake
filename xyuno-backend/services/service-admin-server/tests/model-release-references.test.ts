import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { configuredModelReleaseReferences } from '../src/infrastructure/model-release-references.js';
test('authenticated release authorities fail closed', async () => {
 let enabled=true;
 let mutation: ((value:any)=>any) | undefined;
 const server=http.createServer((req,res)=>{
 const price=req.url!.includes('model-prices');
 assert.equal(req.headers.authorization,price?'Bearer p':'Bearer g');
 res.setHeader('content-type','application/json');
 const payload = price?{code:'ok',data:{unit_price:0,input_price:1,output_price:0,max_charge:10,model:'m',pricing_ref:'price:m:2',revision:2,mode:'tokens',enabled}}:{code:'ok',data:{ref:'g',exists:true,mode:'enforce'}};
 res.end(JSON.stringify(mutation ? mutation(payload) : payload));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try {
 const base=`http://127.0.0.1:${(server.address() as any).port}`;
 const check=configuredModelReleaseReferences({MODEL_PRICE_AUTHORITY_URL:base,MODEL_PRICE_AUTHORITY_TOKEN:'p',MODEL_GUARDRAIL_AUTHORITY_URL:base,MODEL_GUARDRAIL_AUTHORITY_TOKEN:'g'});
 const model={id:'m',pricing_ref:'price:m:2',guardrail_policy_ref:'g'};
 assert.deepEqual(await check(model), {pricing_mode:'tokens',guardrail_mode:'enforce'});
 for (const base of ['http://example.com','https://user:password@example.com']) {
 await assert.rejects(configuredModelReleaseReferences({MODEL_PRICE_AUTHORITY_URL:base,MODEL_PRICE_AUTHORITY_TOKEN:'p',MODEL_GUARDRAIL_AUTHORITY_URL:base,MODEL_GUARDRAIL_AUTHORITY_TOKEN:'g'})(model),/HTTPS/);
 }
 for (const change of [
 (v:any)=>({...v,code:'error'}),
 (v:any)=>v.data,
 (v:any)=>({...v,data:{...v.data,model:'other'}}),
 (v:any)=>({...v,data:{...v.data,input_price:-1}}),
 (v:any)=>({...v,data:{...v.data,ref:'other'}}),
 ]) {
 mutation=change;
 await assert.rejects(check(model));
 }
 mutation=undefined;
 enabled=false; await assert.rejects(check(model),/售价引用/);
 await assert.rejects(configuredModelReleaseReferences({})(model),/未配置/);
 }finally{await new Promise<void>(r=>server.close(()=>r()));}
});
