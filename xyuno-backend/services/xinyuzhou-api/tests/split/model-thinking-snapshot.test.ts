import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {validate} from '../../src/business/model-sync.js';
const target={tenant_id:'t',node_id:'n'};
function check(extra:Record<string,unknown>={}) {
 const payload=JSON.stringify({...target,sequence:'1',models:[{id:'alias',version:1,display_name:'Alias',provider_id:'p',upstream_model:'qwen4-max',context_tokens:2048,output_tokens:100,thinking_levels:['none','high'],pricing_ref:'p',guardrail_policy_ref:'g',permissions:[{configuration_ids:[],capabilities:['text']}],...extra}]});
 return validate(payload,{event_id:'event',sequence:'1',emergency:false,digest:createHash('sha256').update(payload).digest('hex')},target);
}
test('thinking selection is optional and explicit none survives the signed snapshot',()=>{
 assert.doesNotThrow(()=>check());
 assert.doesNotThrow(()=>check({thinking_level:'none'}));
 assert.doesNotThrow(()=>check({thinking_level:'high'}));
});
test('thinking selection must match the real upstream and published capability subset',()=>{
 for(const extra of [{thinking_level:'low'},{thinking_level:null},{thinking_levels:['invalid']},{thinking_levels:['high','high']},{upstream_model:'unknown'},{upstream_model:'minimax/minimax-m4'}]) assert.throws(()=>check(extra));
});
