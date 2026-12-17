import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelCatalogService } from '../src/business/model-catalog.js';
import { distributionBatch } from '../src/business/model-distribution.js';

test('catalog validates upstream thinking capability and preserves selected level in snapshots', async () => {
  let saved: any;
  const store = { change: async (_id: string, _revision: number, change: any) => { saved = await change(undefined, [], {}); return saved.item; } };
  const service = new ModelCatalogService(store as any);
  const actor = { id: 'admin', name: 'admin', role: 'superadmin' as const };
  const model = {id:'public-alias',display_name:'Model',provider_id:'provider',upstream_model:'qwen4-max',credential_ref:'vault/provider',context_tokens:4096,output_tokens:500,capabilities:['text'],thinking_levels:['none','low'],thinking_level:'none',scopes:[{tenant_id:'t',node_ids:['n'],configuration_ids:[],capabilities:['text']}]};
  const save = (value: any) => service.handle(actor,'POST',['public-alias','draft'],{revision:0,reason:'test',model:value});
  await save(model);
  assert.equal(saved.item.draft.thinking_level,'none');
  const release: any = {version:1,action:'publish',model:saved.item.draft};
  assert.equal(JSON.parse(distributionBatch([release],[release],'1')[0]!.payload).models[0].thinking_level,'none');
  for (const changed of [{thinking_level:'high'},{thinking_levels:['low','low']},{thinking_levels:['ultra']},{capabilities:['text','audio']},{upstream_model:'unknown'},{upstream_model:'[次]kimi-k3.1-pro'}]) {
    await assert.rejects(save({...model,...changed}), /思考|纯文本/);
  }
  const {thinking_level: _, ...unset} = model;
  await save({...unset, upstream_model:'unknown',thinking_levels:[]});
  const legacy: any = {version:1,action:'publish',model:saved.item.draft};
  assert.equal(Object.hasOwn(JSON.parse(distributionBatch([legacy],[legacy],'2')[0]!.payload).models[0],'thinking_level'),false);
});
