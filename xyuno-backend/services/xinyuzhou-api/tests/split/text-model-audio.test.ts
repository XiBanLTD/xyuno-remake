import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HttpProviderInference} from '../../src/business/inference/http-provider.js';
import type {InferenceAccount} from '../../src/business/ports/inference.js';

// Invalid media must fail before route resolution, reservation, or upstream IO.
const untouched = new Proxy({}, {get() {throw new Error('unexpected external side effect');}});
const provider = new HttpProviderInference(untouched as never, untouched as never, untouched as never, untouched as never, untouched as never, untouched as never);
const account = {id:'account',tenant_id:'tenant'} as InferenceAccount;
for (const model of ['public-text', '']) {
  test(`text provider rejects audio before external side effects (${model || 'default'})`, async () => {
    const request = {model,messages:[{role:'user',content:'hello'}]};
    for (const audio of [{input:'T2dnUw=='},{output:true}]) {
      await assert.rejects(provider.generate(account,{...request,audio}), {code:'unknown_field'});
    }
    await assert.rejects(provider.generate(account,{...request,messages:[{role:'user',content:[{type:'input_audio',input_audio:{data:'T2dnUw==',format:'opus'}}]}]}), {code:'invalid_request'});
  });
}
