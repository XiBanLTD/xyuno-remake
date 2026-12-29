// 灵芯路线的大卡：设定超过 5000 单位时按 V4 的方式截取（句末截断、前后状态栏与变量先占位、首个截断字段之后不再放入），
// 不超限的卡与其他路线的发送内容不变，截取后的会话放得进灵芯窗口。
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, compressionPlan } from '../src/business/context/planner.ts';
import { lingxinSnapshot, LINGXIN_ROLE_LIMIT } from '../src/business/context/lingxin-role.ts';
const conversation = (content: Record<string, unknown>, model?: string) => ({
  next_seq: 1, ...(model ? { model } : {}), work_snapshot: { kind: 'character', name: '角色', content },
}) as never;
const sentence = (n: number) => '她轻声说话。'.repeat(n);
test('the limit is the V4 value 5000', () => assert.equal(LINGXIN_ROLE_LIMIT, 5000));
test('a card within the limit is the same object and the request is unchanged', () => {
  const card = conversation({ identity: sentence(100), personality: sentence(100), plotRules: sentence(100) });
  assert.equal(lingxinSnapshot(card), (card as { work_snapshot: unknown }).work_snapshot);
});
test('another route, or a story, is never clipped', () => {
  const big = { identity: sentence(2000) };
  assert.equal(lingxinSnapshot(conversation(big, 'qwen-plus-direct')).content.identity, big.identity);
  const story = { work_snapshot: { kind: 'story', name: '故事', content: big } } as never;
  assert.equal(lingxinSnapshot(story), (story as { work_snapshot: unknown }).work_snapshot);
});
test('an oversized card is clipped at a sentence end, later fields are dropped, the saved card is untouched', () => {
  const content = { identity: sentence(500), personality: '性格甲。'.repeat(500), plotRules: '规则乙。'.repeat(500), replyStyle: '风格丙。' };
  const original = structuredClone(content);
  const clipped = lingxinSnapshot(conversation(content)).content;
  assert.deepEqual(content, original);
  assert.ok(String(clipped.identity).length <= LINGXIN_ROLE_LIMIT);
  assert.ok(String(clipped.identity).endsWith('。'));
  // identity is 3000 units, personality is clipped to the remaining room, everything after it is dropped.
  assert.equal(String(clipped.identity), content.identity);
  assert.ok(String(clipped.personality).length > 0 && String(clipped.personality).length <= 2000);
  assert.ok(String(clipped.personality).endsWith('。'));
  assert.equal(clipped.plotRules, '');
  assert.equal(clipped.replyStyle, '');
});
test('status bar rules and variables take their room first', () => {
  const before = '<div>前置</div>';
  const content = { identity: sentence(1500), before, variables: { hp: { type: 'integer', label: '体力', description: 'x'.repeat(400) } } };
  const clipped = lingxinSnapshot(conversation(content)).content;
  assert.equal(clipped.before, before);
  assert.ok(String(clipped.identity).length < 5000 - 400);
});
test('a card of 35000 units can open a session and a turn on the Lingxin window', () => {
  const content = { identity: sentence(3000), personality: sentence(3000), scenario: sentence(1500), plotRules: sentence(2000) };
  const context = assemble({ conversation: conversation(content), input: '你好' });
  const plan = compressionPlan(context, { budget: 12000, promptBudget: 9100, inputBudget: 2900, force: true });
  assert.ok(plan.history_budget >= 0);
  // the same card on an external route is sent in full and is not clipped
  const full = assemble({ conversation: conversation(content, 'qwen-plus-direct'), input: '你好' });
  assert.ok(full.system.length > context.system.length + 20000);
});
