import test from 'node:test';
import assert from 'node:assert/strict';
import {ApplicationService} from '../../src/business/application/service.js';
import {BusinessError} from '../../src/business/rules.js';
const account={id:'account',tenant_id:'tenant',grants:['chat:text']};
test('synchronous completion retains its response and call order when audit storage fails',async()=>{
 const calls=[];
 const service=new ApplicationService({
  require:async(...args)=>calls.push(['require',...args]),
  auditStart:async details=>{calls.push(['start',details]);throw new Error('audit unavailable');},
  generate:async(a,body,options)=>{calls.push(['generate',a,body,options]);return{text:'原同步回复',usage:{total_tokens:7}};},
  auditFinish:async(...args)=>{calls.push(['finish',...args]);throw new Error('audit unavailable');},
 });
 const result=await service.synchronousChat(account,{model:'qwen3.7-plus',messages:[]},{requestId:'same-request',configuration:'config'});
 assert.deepEqual(calls.map(c=>c[0]),['require','start','generate','finish']);
 assert.equal(result.id,'chatcmpl_same-request');assert.equal(result.object,'chat.completion');
 assert.deepEqual(result.choices,[{index:0,message:{role:'assistant',content:'原同步回复'},finish_reason:'stop'}]);
 assert.deepEqual(result.usage,{total_tokens:7});assert.equal(calls[2][3].requestId,'same-request');
 assert.equal(calls[2][3].configuration,'config');assert.ok(calls[2][3].signal instanceof AbortSignal);
 assert.equal(calls[3][2],'completed');
});
test('completion validation precedes capabilities and preserves upstream failure despite audit failure',async()=>{
 let invoked=0;const upstream=new BusinessError('unavailable','provider_unavailable','原始失败');const finishes=[];
 const service=new ApplicationService({require:async()=>{invoked++;},auditStart:async()=>{},generate:async()=>{throw upstream;},auditFinish:async(...args)=>{finishes.push(args);throw new Error('audit failure');}});
 await assert.rejects(service.synchronousChat({...account,grants:[]},{},{conversation:'disallowed'}),{code:'permission_denied'});
 assert.equal(invoked,0);
 await assert.rejects(service.synchronousChat(account,{},{conversation:'disallowed'}),{code:'unsupported_parameter'});
 assert.equal(invoked,0);
 await assert.rejects(service.synchronousChat(account,{model:'m'},{requestId:'failed-request'}),error=>error===upstream);
 assert.equal(invoked,1);assert.deepEqual(finishes,[['api:account:failed-request','failed',{}, {code:'provider_unavailable',message:'原始失败'}]]);
});
test('conversation enqueue checks ownership then safety then capability before durable admission',async()=>{
 const calls=[];let exists=false;
 const service=new ApplicationService({repository:{findConversation:async()=>{calls.push('owned');return exists?{kind:'story',work_snapshot:{kind:'story'},configuration_id:'config'}:undefined;}},enforce:async(a,o)=>{calls.push(o.kind);},require:async(a,c,config)=>{calls.push([c,config]);},enqueue:async(...args)=>{calls.push('enqueue');return args;}});
 await assert.rejects(service.enqueue(account,'id','turn',{},'key'),{code:'not_found'});assert.deepEqual(calls,['owned']);
 exists=true;calls.length=0;const body={text:'原始输入'};const result=await service.enqueue(account,'id','turn',body,'key');
 assert.deepEqual(calls,['owned','story',['conversation.turn','config'],'enqueue']);assert.equal(result[3],body);assert.equal(result[4],'key');
});
