// Author budget taken from V4 (tests/authoring-budget.test.mjs): one count for every card, 30000 quota / 35000 save limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { authorLimit, authorSaveLimit, authorUnits, fieldUsage, primaryPersona } from '../runtime/story-lines.mjs';
import { openingForModel, layoutText } from '../runtime/opening-layout.mjs';
import { statusPromptRule } from '../runtime/status-bar-rules.mjs';
import { authoredOutputRules } from '../runtime/imported-status-contract.mjs';
test('limits and helpers', () => {
  assert.equal(authorLimit, 30000);
  assert.equal(authorSaveLimit, 35000);
  assert.equal(fieldUsage('  字 '), 1);
  assert.equal(fieldUsage(undefined), 0);
  assert.equal(primaryPersona({ identity: '甲', personality: '乙' }), '甲\n\n乙');
  assert.equal(primaryPersona({ personality: '乙' }), '乙');
});
test('author text and displayed field counts share one limit in both prompt tiers', () => {
  for (const promptTier of ['standard', 'extended']) {
    const card = { name: '作品', identity: '　', promptTier };
    assert.equal(authorUnits(card), 0);
    Object.assign(card, { characterName: ' 主角 ', identity: '字', opening: '开场',
      supportingRoles: [{ name: '配角', description: '配角设定' }], player: { name: '我', description: '玩家' },
      before: '前', after: '后', outputRules: '规则', plotRules: '剧情', replyStyle: '文风' });
    const base = authorUnits(card);
    assert.equal(base, 22);
    Object.assign(card, { innerOs: true, pureChat: { enabled: true }, introduction: '简介', authorNote: '附言', presentation: { css: '.sample {}', showcase: '<p>海报</p>' } });
    assert.equal(authorUnits(card), base);
    for (const n of [5000, 5001, 30000, 30001]) assert.equal(authorUnits({ ...card, identity: '字'.repeat(1 + n - base) }), n);
    assert.equal(authorUnits({ ...card, cardType: 'multi', protagonists: [{ name: '主角', persona: '字' }] }), base);
  }
});
test('the quick form counts the card name instead of the character name', () => {
  assert.equal(authorUnits({ name: '雨夜', characterName: '陆', identity: '馆员' }, true), 4);
  assert.equal(authorUnits({ name: '雨夜', characterName: '陆', identity: '馆员' }), 3);
});
test('the opening is counted as the model reads it', () => {
  const layout = '<div class="card"><message who="陆时">你好</message><narration>雨</narration></div>';
  assert.equal(openingForModel(layout), layoutText(layout));
  assert.equal(authorUnits({ opening: layout }), openingForModel(layout).trim().length);
  assert.equal(openingForModel('纯文本'), '纯文本');
});
test('a unified status bar contributes only its prose rules; display markup is not counted', () => {
  assert.equal(statusPromptRule({ before: '规则文字', statusBarMode: undefined }, 'before'), '规则文字');
  assert.equal(statusPromptRule({ before: '规则<div>展示</div>', statusBarMode: 'unified' }, 'before'), '规则');
  assert.equal(statusPromptRule({ before: '<div>只有展示</div>', statusBarMode: 'unified' }, 'before'), '');
  assert.equal(statusPromptRule({ before: '无标记', statusBarMode: 'unified' }, 'before'), '无标记');
  assert.equal(statusPromptRule({}, 'after'), '');
  assert.equal(authorUnits({ before: '规则<div>' + '展示'.repeat(500) + '</div>', statusBarMode: 'unified' }), 2);
});
test('plain output rules are counted as written', () => {
  assert.equal(authoredOutputRules({ outputRules: '规则' }), '规则');
  assert.equal(authoredOutputRules({}), '');
});
