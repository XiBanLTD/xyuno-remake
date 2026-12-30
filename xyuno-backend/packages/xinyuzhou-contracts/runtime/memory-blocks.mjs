// 分块记忆（批 6，C4）：按周期把一段原文整理成短期记忆块，三个相邻的短期块再合并为长期块。
// 本文件只放纯规则：怎样选区间、哪些块替代原文、默认模板。任务、计费与存储在 Client。
// 取 V4 `memory-archive.mjs`、`block-memory.mjs`、`memory-templates.mjs` 的规则，区间以消息序号而不是轮次计。
export const SHORT_LIMIT = 320;
export const LONG_LIMIT = 650;
const SECTIONS = '\n在 summary 字符串内用【剧情回顾】【关系现状】【未结事项】分段，忠实记录来源中发生的事。';
/** 绑定了 memory_short、memory_long 模板时用绑定的文本，没有绑定用这里；文本接在摘要系统提示之后。 */
export const DEFAULT_MEMORY_TEMPLATES = Object.freeze({ short: SECTIONS, long: SECTIONS });
export const memoryLimit = kind => kind === 'long' ? LONG_LIMIT : SHORT_LIMIT;
const within = (blocks, seq) => blocks.some(block => seq >= block.from_seq && seq <= block.through_seq);
/**
 * 下一个要整理的短期区间：在尚未被任何块（成功或已跳过）占用的消息里，取第一段连续的、不少于 `interval` 轮的原文，
 * 区间是其中前 `interval` 轮。轮 = 一条玩家消息紧跟一条角色回复；开场白等不成对的消息不计也不入块。
 * `messages` 是有效消息，按 seq 升序；`blocks` 是仍与原文一致的块。没有够数的一段返回 null。
 */
export function nextShortRange(messages, blocks, interval) {
  let run = [];
  const found = () => {
    const turns = [];
    for (let i = 0; i + 1 < run.length; i++) {
      if (run[i].role === 'user' && run[i + 1].role === 'assistant') { turns.push([run[i], run[i + 1]]); i++; }
    }
    return turns.length >= interval ? { from_seq: turns[0][0].seq, through_seq: turns[interval - 1][1].seq, turns: interval } : null;
  };
  for (const message of messages) {
    if (within(blocks, message.seq)) {
      const range = found();
      if (range) return range;
      run = [];
    } else run.push(message);
  }
  return found();
}
/** 可合并为长期块的三个短期块：序号上相邻（中间没有被跳过的块）、都已成功，且还没有被一个长期块覆盖。 */
export function longSources(blocks) {
  const longs = blocks.filter(block => block.kind === 'long' && block.status === 'ok');
  const shorts = blocks.filter(block => block.kind === 'short').sort((a, b) => a.from_seq - b.from_seq);
  const open = block => block.status === 'ok' && !longs.some(long => long.from_seq <= block.from_seq && long.through_seq >= block.through_seq);
  for (let i = 2; i < shorts.length; i++) {
    const three = shorts.slice(i - 2, i + 1);
    if (three.every(open)) return three;
  }
  return [];
}
/**
 * 随上下文送入模型的块：只取成功的块、整段落在 `after` 之后和 `before` 之前、没有被长期块覆盖的短期块，
 * 从新到旧装到 `allowance` 为止（块不截断），返回时按序号升序。入选的块所覆盖的原文不再作为历史送出。
 */
export function selectBlocks(blocks, { after = 0, before = Infinity, allowance, measure = value => value.length }) {
  const ok = blocks.filter(block => block.status === 'ok' && block.from_seq > after && block.through_seq < before);
  const longs = ok.filter(block => block.kind === 'long');
  const eligible = ok.filter(block => block.kind === 'long' || !longs.some(long => long.from_seq <= block.from_seq && long.through_seq >= block.through_seq))
    .sort((a, b) => b.through_seq - a.through_seq || (a.kind === 'long' ? -1 : 1));
  const chosen = [];
  let used = 0;
  for (const block of eligible) {
    const size = measure(block.text);
    if (used + size > allowance) continue;
    used += size;
    chosen.push(block);
  }
  return chosen.sort((a, b) => a.from_seq - b.from_seq);
}
