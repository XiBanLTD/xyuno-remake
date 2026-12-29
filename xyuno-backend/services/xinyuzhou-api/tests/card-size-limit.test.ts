// Card size is limited like V4: authorUnits above 35000 is refused with character_card_too_large when a
// card is authored (create, update, every story line); previews, stored snapshots and casting do not re-apply it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateContent, validateCardBudget } from '../src/business/works/service.ts';
import { authorUnits, authorLimit, authorSaveLimit } from '@xinyuzhou/contracts/story-lines';
const tooLarge = (error: unknown) => (error as { code?: string }).code === 'character_card_too_large';
const card = (identity: string, extra: Record<string, unknown> = {}) => ({ identity, ...extra });
const sized = (units: number, extra: Record<string, unknown> = {}) => {
  const base = authorUnits(card('角', extra));
  return card('角'.repeat(1 + units - base), extra);
};
test('the limits are the V4 values: 30000 editor quota, 35000 hard save limit', () => {
  assert.equal(authorLimit, 30000);
  assert.equal(authorSaveLimit, 35000);
});
test('a card up to 35000 units saves, 35001 is refused with the V4 message and details', () => {
  for (const units of [8001, 30000, 30001, 35000]) {
    const content = sized(units);
    assert.equal(authorUnits(content), units);
    assert.deepEqual(validateContent('character', structuredClone(content), '角色'), content);
  }
  const over = sized(35001);
  assert.throws(() => validateContent('character', over, '角色'), (error: { code?: string; message?: string; details?: unknown; kind?: string }) =>
    tooLarge(error) && error.kind === 'invalid' && error.message === 'Token 超出 1，请删减后再提交。' &&
    JSON.stringify(error.details) === JSON.stringify({ characters: 35001, limit: 35000, unit: 'chars' }));
  assert.throws(() => validateContent('character', sized(40000), '角色'), (error: { message?: string }) => error.message === 'Token 超出 5000，请删减后再提交。');
});
test('what counts: prompt-bearing fields, not display fields, and trimmed field lengths', () => {
  const base = { characterName: ' 主角 ', identity: '字', opening: '开场', supportingRoles: [{ id: 'a', name: '配角', description: '配角设定' }], player: { name: '我', description: '玩家' },
    before: '前', after: '后', outputRules: '规则', plotRules: '剧情', replyStyle: '文风' };
  assert.equal(authorUnits(base), 22);
  const display = { ...base, introduction: '简介'.repeat(3000), authorNote: '附言'.repeat(3000), presentation: { css: '.sample {}', showcase: '<p>海报</p>' }, innerOs: true };
  assert.equal(authorUnits(display), 22);
  assert.equal(authorUnits({ ...base, cardType: 'multi', protagonists: [{ name: '主角', persona: '字' }] }), 22);
  assert.equal(authorUnits({ identity: '　', personality: ' ' }), 0);
  // The card is refused on the sum of the fields, not on one field alone.
  const parts = { identity: '甲'.repeat(12000), personality: '乙'.repeat(12000), plotRules: '丙'.repeat(10999) };
  assert.equal(authorUnits(parts), 35001); // identity and personality are joined by a two-unit separator
  assert.throws(() => validateContent('character', parts, '角色'), tooLarge);
});
test('each story line is measured on its own with the root fields it inherits, and the message names the line', () => {
  const line = (id: string, units: number) => ({ id, title: id, intro: '', opening: '你好', plotRules: '甲'.repeat(units) });
  const root = { identity: '角' };
  const fits = validateContent('character', { ...root, stories: [line('story_a', 34990), line('story_b', 34990)] }, '角色');
  assert.equal(fits.stories?.length, 2);
  assert.throws(() => validateContent('character', { ...root, stories: [line('story_a', 100), line('story_b', 35100)] }, '角色'),
    (error: { code?: string; message?: string }) => tooLarge(error) && /^世界线2 Token 超出/.test(error.message || ''));
});
test('only characters are measured: a story script is not limited by the author budget', () => {
  assert.doesNotThrow(() => validateContent('story', { chapters: [{ id: 'c', title: '一', text: '长'.repeat(100000) }] }, '剧本'));
});
test('a preview is never refused for size and reports the units against the editor quota', () => {
  const big = sized(36000);
  assert.doesNotThrow(() => validateContent('character', structuredClone(big), '角色', { preview: true }));
  assert.throws(() => validateContent('character', structuredClone(big), '角色'), tooLarge);
});
test('revalidating a stored snapshot (publication, casting, conversation start) does not apply the size limit again', () => {
  const stored = { kind: 'character', name: '长卡', content: sized(32000) };
  assert.equal(validateCardBudget(structuredClone(stored)).content.identity, stored.content.identity);
  const withCast = { kind: 'character', name: '合演', content: { identity: '角', cast: [{ name: '长卡', content: sized(34000) }] } };
  assert.doesNotThrow(() => validateCardBudget(withCast));
});
