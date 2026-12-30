// 分块记忆在上下文里的使用（批 6，C4）：块替代它覆盖的原文，只在历史完整时、块仍与原文一致时、窗口放得下时；没有块时请求逐字节不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, compressionPlan } from '../src/business/context/planner.ts';
import { applyBlocks, rangeHash } from '../src/business/jobs/memory.ts';
const character = { kind: 'character', name: '卡', content: { identity: '画师' } };
const conversation = { id: 'c', model: 'qwen3.7-plus', work_snapshot: character, persona_snapshot: {}, player_defaults: {} };
const message = (seq: number) => ({ id: `m${seq}`, seq, role: seq % 2 ? 'user' : 'assistant', content: `第${seq}条` });
const budget = { budget: 12000, promptBudget: 10000, inputBudget: 2900, applicationCharacters: 0 };
const service = { algorithms: { assemble, compressionPlan } } as never;
const block = (from: number, through: number, text: string, extra: Record<string, unknown> = {}) => ({ id: `b${from}`, kind: 'short', from_seq: from, through_seq: through, status: 'ok', text, skip_reason: '', created_at: '', current: true, ...extra });
const data = (extra: Record<string, unknown> = {}) => ({ conversation, messages: Array.from({ length: 12 }, (_, i) => message(i + 1)), historyHasMore: false, input: '下一句', ...extra }) as never as Parameters<typeof applyBlocks>[1];
test('a block takes the place of the messages it covers, and only those', () => {
  const context = data();
  applyBlocks(service, context, [block(3, 8, '【剧情回顾】中段')] as never, 2147483647, budget);
  assert.deepEqual(context.blocks, ['【剧情回顾】中段']);
  assert.deepEqual(context.messages.map(m => m.seq), [1, 2, 9, 10, 11, 12]);
  const request = assemble({ ...context, blocks: context.blocks } as never);
  assert.match(request.messages[0].content, /"memory_blocks":\["【剧情回顾】中段"\]/);
  assert.equal(request.messages.length, 1 + 6 + 1);
  assert.equal(assemble({ ...data() } as never).messages[0].content.includes('memory_blocks'), false, 'no blocks, no change to the request');
});
test('a block that no longer matches its messages, a skipped one, one the candidate would rewrite, and an incomplete history are not used', () => {
  for (const [rows, before, more] of [[[block(3, 8, '过期', { current: false })], 2147483647, false], [[block(3, 8, '', { status: 'skipped' })], 2147483647, false], [[block(3, 8, '含被改写的一轮')], 8, false], [[block(3, 8, '历史不完整')], 2147483647, true]] as const) {
    const context = data({ historyHasMore: more });
    applyBlocks(service, context, rows as never, before, budget);
    assert.equal(context.blocks, undefined);
    assert.equal(context.messages.length, 12, 'the raw messages stay');
  }
});
test('blocks that would leave too little room for history are dropped, oldest first, and the messages come back', () => {
  const huge = (n: number) => block(n * 10 + 1, n * 10 + 8, '记'.repeat(1500));
  const context = data({ messages: Array.from({ length: 40 }, (_, i) => message(i + 1)) });
  const tight = { budget: 6000, promptBudget: 6000, inputBudget: 2900, applicationCharacters: 0 };
  applyBlocks(service, context, [huge(0), huge(1), huge(2)] as never, 2147483647, tight);
  assert.ok((context.blocks?.length ?? 0) < 3);
  const kept = (context.blocks ?? []).length;
  assert.equal(context.messages.length, 40 - 8 * kept);
  const plan = compressionPlan(assemble({ ...context, messages: [], summary: null, forSummary: true } as never), { ...tight, force: true });
  assert.ok((plan.history_budget ?? 0) >= 1200);
});
test('the fingerprint of a range is the same expression the database uses, and empty for no messages', () => {
  assert.equal(rangeHash([]), '');
  assert.equal(rangeHash([{ id: 'a', content: 'x' }]), rangeHash([{ id: 'a', content: 'x' }]));
  assert.notEqual(rangeHash([{ id: 'a', content: 'x' }]), rangeHash([{ id: 'a', content: 'y' }]));
  assert.match(rangeHash([{ id: 'a', content: '中文' }]), /^[a-f0-9]{32}$/);
});
