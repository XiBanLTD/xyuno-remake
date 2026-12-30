// 作品字段在推理侧的使用（批 6，R1 遗留）：历史后置指令、多主角名单；其余的卡提示词保持逐字节不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, setting } from '../src/business/context/planner.ts';
import { lingxinSnapshot } from '../src/business/context/lingxin-role.ts';
const character = (content: Record<string, unknown>) => ({ kind: 'character', name: '卡', content });
const prompt = (content: Record<string, unknown>) => setting(character(content), {}, { semanticOutput: true, playerDefault: false });
test('a card without the new fields produces exactly the prompt it produced before', () => {
  const content = { identity: '画师', personality: '安静', scenario: '雨夜', plotRules: '循序渐进', replyStyle: '短句', outputRules: '只写对白', opening: '你好' };
  assert.equal(prompt(content), prompt({ ...content, promptTier: 'standard', stageEnabled: false }));
  assert.doesNotMatch(prompt(content), /历史后置指令|多角色卡/);
});
test('postHistoryInstruction is a labelled rule at the end of the card text', () => {
  const text = prompt({ identity: '画师', outputRules: '只写对白', postHistoryInstruction: '结尾留白，不替玩家决定。' });
  assert.match(text, /【历史后置指令】\n结尾留白，不替玩家决定。/);
  assert.ok(text.indexOf('【输出规范】') < text.indexOf('【历史后置指令】'));
});
test('a multi-character card lists its leads; the default lead supplies the persona and supporting roles are folded in', () => {
  const content = { cardType: 'multi', characterName: '甲', identity: '', protagonists: [{ name: '甲', persona: '甲的人设', age: 20 }, { name: '乙', persona: '乙的人设' }],
    supportingRoles: [{ id: 's', name: '丙', description: '丙的描述' }] };
  const text = prompt(content);
  assert.match(text, /【多角色卡｜主角清单｜平台规则】/);
  assert.match(text, /2\. 乙｜乙的人设/);
  assert.match(text, /3\. 丙｜丙的描述/);
  assert.match(text, /甲的人设/);
  assert.doesNotMatch(text, /【配角：丙】/);
});
test('the assembled request carries the new rules and stays inside the same message layout', () => {
  const context = assemble({ conversation: { id: 'c', model: 'qwen3.7-plus', work_snapshot: character({ identity: '画师', postHistoryInstruction: '留白' }), persona_snapshot: {}, player_defaults: {} } as never,
    messages: [{ id: 'm1', seq: 1, role: 'user', content: '早' }, { id: 'm2', seq: 2, role: 'assistant', content: '早安' }] as never, input: '今天呢' });
  assert.deepEqual(context.messages.map(message => message.role), ['system', 'user', 'assistant', 'user']);
  assert.match(context.messages[0].content, /【历史后置指令】\n留白/);
  assert.equal(context.messages.at(-1)!.content, '今天呢');
});
test('the Lingxin clipping still returns the same snapshot object for cards that fit', () => {
  const snapshot = character({ identity: '画师', postHistoryInstruction: '留白' });
  assert.equal(lingxinSnapshot({ model: 'qwen3.7-plus', work_snapshot: snapshot as never }), snapshot);
});
