import test from 'node:test';
import assert from 'node:assert/strict';
import { nextShortRange, longSources, selectBlocks, memoryLimit, DEFAULT_MEMORY_TEMPLATES } from '../runtime/memory-blocks.mjs';
const turns = (count, start = 1) => Array.from({ length: count * 2 }, (_, i) => ({ seq: start + i, role: i % 2 ? 'assistant' : 'user', content: `m${start + i}` }));
test('the first run of enough complete turns gives the range, and an opening message is not a turn', () => {
  const opening = { seq: 1, role: 'assistant', content: '开场白' };
  const messages = [opening, ...turns(4, 2)];
  assert.deepEqual(nextShortRange(messages, [], 4), { from_seq: 2, through_seq: 9, turns: 4 });
  assert.equal(nextShortRange(messages, [], 5), null);
  assert.deepEqual(nextShortRange(turns(6), [], 4), { from_seq: 1, through_seq: 8, turns: 4 }, 'only the first interval of turns');
});
test('messages inside a block (done or skipped) are never taken again, and a run broken by a block counts on its own', () => {
  const messages = turns(8);
  assert.deepEqual(nextShortRange(messages, [{ from_seq: 1, through_seq: 8 }], 4), { from_seq: 9, through_seq: 16, turns: 4 });
  assert.deepEqual(nextShortRange(messages, [{ from_seq: 5, through_seq: 8 }], 4), { from_seq: 9, through_seq: 16, turns: 4 }, 'two turns before the block are too few, the run after it counts');
  assert.equal(nextShortRange(messages, [{ from_seq: 5, through_seq: 10 }], 4), null);
  assert.equal(nextShortRange(messages, [{ from_seq: 1, through_seq: 14 }], 4), null);
});
test('an unpaired message ends a pair, not the run', () => {
  const messages = [...turns(2), { seq: 5, role: 'assistant', content: '多出来的' }, ...turns(2, 6)];
  assert.deepEqual(nextShortRange(messages, [], 4), { from_seq: 1, through_seq: 9, turns: 4 });
});
const short = (from, status = 'ok') => ({ kind: 'short', from_seq: from, through_seq: from + 29, status, text: `短${from}` });
test('three adjacent finished short blocks make a long block; a skipped one between them breaks the run', () => {
  assert.deepEqual(longSources([short(1), short(31), short(61)]).map(b => b.from_seq), [1, 31, 61]);
  assert.deepEqual(longSources([short(1), short(31, 'skipped'), short(61)]), []);
  assert.deepEqual(longSources([short(1), short(31), short(61, 'skipped'), short(91), short(121), short(151)]).map(b => b.from_seq), [91, 121, 151]);
  assert.deepEqual(longSources([short(1), short(31), short(61), { kind: 'long', status: 'ok', from_seq: 1, through_seq: 90, text: '长' }]), [], 'already merged');
});
test('the context takes finished blocks newest first within the allowance and drops a short block a long one covers', () => {
  const blocks = [short(1), short(31), short(61), { kind: 'long', status: 'ok', from_seq: 1, through_seq: 90, text: '长'.repeat(10) }, short(91), short(121, 'skipped')];
  const picked = selectBlocks(blocks, { allowance: 1000 });
  assert.deepEqual(picked.map(b => [b.kind, b.from_seq]), [['long', 1], ['short', 91]]);
  assert.deepEqual(selectBlocks(blocks, { allowance: 12 }).map(b => [b.kind, b.from_seq]), [['short', 91]], 'newest first: the long block no longer fits after it');
  assert.deepEqual(selectBlocks(blocks, { allowance: 1000, after: 30 }).map(b => b.from_seq), [31, 61, 91], 'a block starting at or before the rolling summary is left out');
  assert.deepEqual(selectBlocks(blocks, { allowance: 1000, before: 100 }).map(b => b.from_seq), [1], 'a candidate rewriting the last turn leaves out blocks that include it');
});
test('limits and default templates', () => {
  assert.equal(memoryLimit('short'), 320);
  assert.equal(memoryLimit('long'), 650);
  assert.match(DEFAULT_MEMORY_TEMPLATES.short, /【剧情回顾】/);
});
