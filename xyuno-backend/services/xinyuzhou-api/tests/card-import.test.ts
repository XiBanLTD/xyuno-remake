// The business wrapper around the contracts parser: strict body, error mapping, and the dry run's validation report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCardImport, previewCardImport } from '../src/business/works/card-import.ts';
import { validateContent } from '../src/business/works/service.ts';
const file = (value: unknown) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');
const card = (data: Record<string, unknown>) => ({ spec: 'chara_card_v2', data });
const code = (fn: () => unknown) => { try { fn(); } catch (error) { const e = error as { code?: string; kind?: string }; return e.code + ':' + e.kind; } return 'none'; };
test('a card imports into content that passes the ordinary creation rules, including story lines', () => {
  const { dryRun, card: imported } = prepareCardImport({ name: 'a.json', data: file(card({ name: '林夏', description: '画师', first_mes: '一', alternate_greetings: ['二', '三'], post_history_instructions: '留白' })), tier: 'extended' });
  assert.equal(dryRun, false);
  const saved = validateContent('character', imported.work.content, imported.work.name);
  assert.equal(saved.promptTier, 'extended');
  assert.equal(saved.postHistoryInstruction, '留白');
  assert.equal(saved.stories?.length, 3);
  assert.equal(saved.stories?.[0].opening, '一');
});
test('the request body is strict: unknown fields, non-base64 data, bad tier and oversized data', () => {
  assert.equal(code(() => prepareCardImport({ name: 'a', data: file('{}'), extra: 1 })), 'unknown_field:invalid');
  assert.equal(code(() => prepareCardImport({ name: 'a', data: '***' })), 'invalid_field:invalid');
  assert.equal(code(() => prepareCardImport({ name: 'a', data: file('{}'), tier: 'huge' })), 'invalid_field:invalid');
  assert.equal(code(() => prepareCardImport({ name: 'a', data: 'A'.repeat(14 * 1024 * 1024) })), 'card_too_large:payload_too_large');
  assert.equal(code(() => prepareCardImport({ name: 'a', data: file('plain') })), 'unsupported_card_format:invalid');
});
test('the dry run reports validation instead of failing, so the player sees why a card cannot be saved', () => {
  const ok = previewCardImport({ name: 'a', data: file(card({ name: '好卡', first_mes: '你好' })), dry_run: true });
  assert.deepEqual(ok.report.validation, { valid: true });
  assert.equal(ok.needsPlacement, false);
  const big = previewCardImport({ name: 'a', data: file(card({ name: '大卡', description: '字'.repeat(36000) })), dry_run: true });
  assert.equal((big.report.validation as { valid: boolean; code?: string }).code, 'character_card_too_large');
});
