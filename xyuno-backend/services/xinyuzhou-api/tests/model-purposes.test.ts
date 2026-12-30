// Batch 6: Platform may name the model for each non-chat use (`purposes`). The field is optional, validated when present, and a use it
// does not name runs on the caller's fallback, so snapshots published before the field existed keep working.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validate } from '../src/business/model-sync.ts';
import { executionModel, type AdmissionSnapshot } from '../src/business/inference/model-admission.ts';
const target = { tenant_id: 't', node_id: 'one' };
const model = (id: string) => ({ id, display_name: id, version: 1, provider_id: 'p', upstream_model: 'm', context_tokens: 4096, output_tokens: 512, thinking_levels: [],
    pricing_ref: 'p', guardrail_policy_ref: 'g', permissions: [{ configuration_ids: [], capabilities: ['text'] }] });
const payload = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...target, sequence: '1', models: [model('a'), model('b')], ...extra });
const check = (extra?: Record<string, unknown>) => { const text = payload(extra); return validate(text, { sequence: '1', digest: createHash('sha256').update(text).digest('hex'), event_id: '', emergency: false }, target); };
test('a snapshot without purposes is still valid', () => { assert.equal(check().models.length, 2); });
test('purposes are accepted when each names a known use, a model in the snapshot, and no use twice', () => {
  assert.equal(check({ purposes: [{ purpose: 'summary', model: 'a' }, { purpose: 'support', model: 'b' }] }).models.length, 2);
  assert.equal(check({ purposes: [] }).models.length, 2);
});
test('unknown uses, unknown models, repeats, extra keys and non-arrays are refused', () => {
  for (const purposes of [[{ purpose: 'chat', model: 'a' }], [{ purpose: 'summary', model: 'zzz' }], [{ purpose: 'summary', model: 'a' }, { purpose: 'summary', model: 'b' }],
    [{ purpose: 'summary', model: 'a', note: 'x' }], 'summary', null]) assert.throws(() => check({ purposes }), /purpose|Unexpected/i);
  assert.throws(() => check({ purposes: [], extra: 1 }), /Unexpected/);
});
test('executionModel takes the named model, else the fallback; a named model that left the snapshot falls back too', async () => {
  const snapshot: AdmissionSnapshot = { tenant_id: 't', purposes: [{ purpose: 'summary', model: 'b' }, { purpose: 'support', model: 'gone' }], models: [{ id: 'a', provider_id: 'p', upstream_model: 'm', permissions: [] }, { id: 'b', provider_id: 'p', upstream_model: 'm', permissions: [] }] };
  const admission = { current: async () => snapshot };
  assert.equal(await executionModel(admission, 'summary', 'a'), 'b');
  assert.equal(await executionModel(admission, 'support', 'a'), 'a');
  assert.equal(await executionModel(admission, 'image', null), null);
  assert.equal(await executionModel({ current: async () => null }, 'summary', 'a'), 'a');
});
