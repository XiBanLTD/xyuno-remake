import test from 'node:test';
import assert from 'node:assert/strict';
import { CHARACTER_EXTRA_FIELDS, MULTI_CHARACTER_LIMIT, characterNameOf, protagonistFields, validateCharacterExtras } from '../runtime/character-contract.mjs';
import { CHARACTER_CARD_LIMIT, characterCardBreakdown, characterCardCharacters } from '../runtime/work-budget.mjs';
import { selectedContent, storiesOf, storyFieldsOf, storyFromRoot, storyKeys } from '../runtime/story-lines.mjs';

const invalid = (content, castLimit) => assert.throws(() => validateCharacterExtras(content, castLimit && { castLimit }), error => error.code === 'invalid_character');

test('the extra field set carries the six fields the player client writes', () => {
  for (const key of ['promptTier', 'storyIntro', 'stories', 'postHistoryInstruction', 'stageEnabled', 'protagonists'])
    assert.ok(CHARACTER_EXTRA_FIELDS.includes(key), key);
});

test('promptTier, stageEnabled, postHistoryInstruction and storyIntro are typed and bounded', () => {
  assert.doesNotThrow(() => validateCharacterExtras({ promptTier: 'standard', stageEnabled: true, postHistoryInstruction: '保持克制', storyIntro: '雨夜开始' }));
  assert.doesNotThrow(() => validateCharacterExtras({ promptTier: 'extended', stageEnabled: false, storyIntro: '简'.repeat(300) }));
  invalid({ promptTier: 'premium' });
  invalid({ promptTier: 1 });
  invalid({ stageEnabled: 'yes' });
  invalid({ postHistoryInstruction: 5 });
  invalid({ postHistoryInstruction: 'a\0b' });
  invalid({ storyIntro: '长'.repeat(301) });
  invalid({ storyIntro: 7 });
});

test('protagonists are structured, bounded and only meaningful on multi-character cards', () => {
  const lead = { name: '天禄', persona: '书屋馆员', age: 30 };
  assert.doesNotThrow(() => validateCharacterExtras({ cardType: 'multi', protagonists: [lead, { name: '玄微', persona: '' }] }));
  invalid({ cardType: 'multi', protagonists: [] });
  invalid({ cardType: 'multi', protagonists: 'x' });
  invalid({ cardType: 'multi', protagonists: [{ ...lead, secret: true }] });
  invalid({ cardType: 'multi', protagonists: [{ ...lead, name: ' ' }] });
  invalid({ cardType: 'multi', protagonists: [{ ...lead, persona: 3 }] });
  invalid({ cardType: 'multi', protagonists: [{ ...lead, age: 0 }] });
  invalid({ cardType: 'multi', protagonists: Array.from({ length: MULTI_CHARACTER_LIMIT + 1 }, (_, i) => ({ name: 'n' + i, persona: '' })) });
  // Supporting roles share the same cast limit.
  invalid({ cardType: 'multi', protagonists: [lead, lead, lead], supportingRoles: Array.from({ length: 8 }, (_, i) => ({ id: String(i), name: 'r' + i })) });
  assert.doesNotThrow(() => validateCharacterExtras({ cardType: 'multi', protagonists: [lead], supportingRoles: Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: 'r' + i })) }));
});

test('supporting roles allow up to nine entries and an empty description, never ten', () => {
  const roles = count => Array.from({ length: count }, (_, i) => ({ id: String(i), name: '配角' + i, description: '' }));
  assert.doesNotThrow(() => validateCharacterExtras({ supportingRoles: roles(9) }));
  invalid({ supportingRoles: roles(10) });
  invalid({ supportingRoles: [{ id: 'a', name: '甲', description: 5 }] });
  invalid({ supportingRoles: [{ id: 'a', name: '甲', extra: 1 }] });
});

test('unknown nested fields and unsafe display rules are still rejected', () => {
  invalid({ commands: [{ id: 'c', label: '指令', text: '文本', secret: true }] });
  invalid({ displayRules: [{ id: 'r', name: '规则', pattern: '(a+)+$', replacement: '', flags: 'g', enabled: true }] });
  invalid({ displayRules: [{ id: 'r', name: '规则', pattern: 'a', replacement: '<script>', flags: 'g', enabled: true }] });
});

test('character name prefers the first protagonist of a multi-character card', () => {
  assert.equal(characterNameOf({ name: '作品', content: { cardType: 'multi', protagonists: [{ name: ' 天禄 ', persona: '' }], characterName: '旧名' } }), '天禄');
  assert.equal(characterNameOf({ name: '作品', content: { characterName: '甲' } }), '甲');
  assert.equal(characterNameOf({ name: '作品', content: { cardType: 'single', protagonists: [{ name: '乙', persona: '' }] } }), '作品');
});

test('protagonistFields folds a legacy multi card and mirrors the first lead into root fields', () => {
  const legacy = { cardType: 'multi', characterName: '天禄', identity: '馆员', personality: '克制', age: 30, supportingRoles: [{ id: 'a', name: '守门人', description: '守书库' }] };
  const folded = protagonistFields(legacy);
  assert.deepEqual(folded.protagonists.map(lead => lead.name), ['天禄', '守门人']);
  assert.equal(folded.protagonists[0].persona, '馆员\n\n克制');
  assert.equal(folded.characterName, '天禄');
  assert.equal(folded.supportingRoles, undefined);
  assert.deepEqual(protagonistFields({ cardType: 'single', characterName: '甲' }), { cardType: 'single', characterName: '甲' });
});

test('postHistoryInstruction and protagonists count toward the card budget once', () => {
  assert.equal(characterCardCharacters({ postHistoryInstruction: '后置' }), 2);
  const multi = { cardType: 'multi', protagonists: [{ name: '甲', persona: '乙乙' }, { name: '丙', persona: '丁', age: 20 }] };
  assert.equal(characterCardCharacters(multi), 1 + 2 + 1 + 1 + 2);
  const mirrored = protagonistFields({ cardType: 'multi', characterName: '甲', personality: '乙乙', protagonists: multi.protagonists });
  assert.equal(characterCardBreakdown(mirrored)['protagonists.0.name'], undefined);
  assert.equal(characterCardBreakdown(mirrored).characterName, 1);
  assert.equal(characterCardBreakdown(mirrored)['protagonists.1.name'], 1);
  assert.ok(characterCardCharacters({ postHistoryInstruction: '长'.repeat(CHARACTER_CARD_LIMIT + 1) }) > CHARACTER_CARD_LIMIT);
});

test('story lines mirror the first line into root fields and round-trip unchanged', () => {
  const root = { storyTitle: '雨夜', storyIntro: '开始', opening: '你好', plotRules: '走向', postHistoryInstruction: '后置', before: '<p>前</p>', after: '<p>后</p>', statusBarMode: 'unified', presentation: { version: 2 } };
  const line = storyFromRoot(root, 'story_a');
  assert.deepEqual(Object.keys(line).filter(key => !storyKeys.includes(key)), []);
  assert.deepEqual(line.presentation.statusSource, { before: '<p>前</p>', after: '<p>后</p>', unified: true });
  assert.equal(line.title, '雨夜');
  const selected = selectedContent({ ...root, identity: '身份', stories: [line] }, line);
  assert.equal(selected.identity, '身份');
  assert.equal(selected.stories, undefined);
  assert.equal(selected.opening, '你好');
  assert.equal(selected.before, '<p>前</p>');
  assert.deepEqual(selected.presentation, { version: 2 });
  assert.equal(storyFieldsOf(line).storyIntro, '开始');
  assert.deepEqual(storiesOf({ stories: [line] }), [line]);
  assert.equal(storiesOf({ opening: 'x' }).length, 1);
});
