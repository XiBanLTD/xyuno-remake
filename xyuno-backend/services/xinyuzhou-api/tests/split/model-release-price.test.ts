import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BillingUseCase } from '../../src/business/billing/service.js';
import type { BillingUnit, BillingRepository } from '../../src/business/ports/billing.js';

test('release price requires an enabled explicit strategy and exact model revision', async () => {
    let items: Record<string, unknown>[] = [];
    const service = new BillingUseCase({read: {prices: async () => items} as unknown as BillingRepository} as BillingUnit);
    await assert.rejects(service.releasePrice('model', 'price:model:1'), /模型没有已启用/);
    items = [{model: 'model', mode: 'free', enabled: true, revision: 1}];
    assert.equal((await service.releasePrice('model', 'price:model:1')).mode, 'free');
    await assert.rejects(service.releasePrice('other', 'price:model:1'));
    items[0].revision = 2;
    await assert.rejects(service.releasePrice('model', 'price:model:1'), /价格版本已变化/);
    items[0].enabled = false;
    await assert.rejects(service.releasePrice('model', 'price:model:2'), /模型没有已启用/);
    items[0] = {model: 'model', mode: 'per_success', enabled: true, revision: 3, unit_price: 100};
    assert.equal((await service.releasePrice('model', 'price:model:3')).unit_price, 100);
});

import {adminListener} from '../../src/api/review-http.js';
test('price authority uses authenticated internal HTTP and never invents a free price', async () => {
 const token='release-authority-fixture-token-123456789';
 const server=adminListener(token,async()=>{throw Error('unexpected delegation');},false,undefined,undefined,undefined,undefined,
  async(model,ref)=>{assert.equal(model,'m');assert.equal(ref,'price:m:1');return {model:'m',pricing_ref:ref,mode:'free',enabled:true,revision:1};});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const address=server.address() as {port:number};const url=`http://127.0.0.1:${address.port}/internal/v1/model-prices/m?pricing_ref=price:m:1`;
  assert.equal((await fetch(url)).status,401);
  const response=await fetch(url,{headers:{Authorization:'Bearer '+token}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).data.pricing_ref,'price:m:1');
 } finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
