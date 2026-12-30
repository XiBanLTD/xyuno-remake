// C4 分块记忆 × 真实本地 v1 Client：每个周期把一段原文整理成短期记忆块，块经三次检测后才写入；
// 失败段跳过、不重试、不收费、不影响主答；三个相邻的短期块合并为长期块；块替代它覆盖的原文送入上下文；
// 按用途价格建子单，成功才结算。
import { beforeAll, describe, expect, test } from 'bun:test';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, MODEL, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
const P = 1_000_000;
const root = { actor: 'root' };
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>;
const isMemory = (body: any) => body.messages?.[0]?.content?.includes('整理会话历史');
const memoryCalls = () => client.provider.calls.filter(call => isMemory(call.body));
const mainCalls = () => client.provider.calls.filter(call => !isMemory(call.body));
const summary = (text: string) => JSON.stringify({ status: 'ok', summary: text });
let summaries: string[] = [];
const MAIN = '<narration>雨还在下。</narration><message who="陆时">好的。</message>';
const db = () => client.fixture.db;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => Promise<T | undefined | false>, what: string, seconds = 20): Promise<T> {
  for (let i = 0; i < seconds * 10; i++) { const value = await read(); if (value) return value; await sleep(100); }
  throw new Error('等待超时：' + what);
}
const blocks = async (conversation: string) => (await db().query('SELECT id,kind,from_seq,through_seq,status,text,skip_reason,action_id FROM conversation_memory_blocks WHERE conversation_id=$1 ORDER BY from_seq,kind', [conversation])).rows;
const memoryJobs = async (conversation: string) => (await db().query("SELECT status,result FROM generation_jobs WHERE conversation_id=$1 AND kind='memory' ORDER BY created_at", [conversation])).rows;
let sequence = 0;
async function start(model: string = LINGXIN) {
  const { business } = await player.as();
  const work = await business.write('/works', 'POST', { kind: 'character', name: '陆时' + sequence++, content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  let conv = await business.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model });
  return { business, conv, id: conv.id as string };
}
async function turn(business: any, id: string, text: string, quote?: unknown) {
  const conv = await business.read(`/conversations/${id}`);
  const task = await business.task(`/conversations/${id}/turns`, { expected_revision: conv.revision, input: { text }, audio: false, ...(quote ? { chat_quote: quote } : {}) }, crypto.randomUUID());
  return business.wait(task);
}
const publish = (body: unknown) => client.fixture.call('POST', '/admin/v1/product/purpose-prices', body, root);
beforeAll(async () => {
  client = await startChatClient('player_memory_blocks', { freeModel: true });
  player = await registerPlayer(client, 'memory', createBrowser(client.fixture.base));
  await client.fund(player.session.account_id, 100 * P);
  client.provider.reply = (n: number) => isMemory(client.provider.calls[n - 1].body) ? (summaries.shift() ?? summary('【剧情回顾】他们在雨夜相遇。')) : MAIN;
  // 每 5 轮整理一次；周期低于收费线，定价模型的短期块收费（FREE 模型的块不收费）。
  await publish({ expected_revision: 0, rules: [{ purpose: 'turn', model: MODEL, price: P, free_price: 0, allow_free: false }, { purpose: 'short', model: MODEL, price: P, free_price: 0, allow_free: false },
    { purpose: 'long', model: MODEL, price: 2 * P, free_price: 0, allow_free: false }], settings: { short_memory: { charge_below: 20, default_interval: 5 } } });
}, 120_000);
describe('短期记忆块', () => {
  test('满一个周期后整理成块，块经三次检测，之后的上下文用块替代它覆盖的原文', async () => {
    const { business, id } = await start();
    const checks = client.checks.length;
    for (let i = 1; i <= 5; i++) await turn(business, id, `第${i}句话`);
    const block = await until(async () => (await blocks(id))[0], '短期块');
    expect(block).toMatchObject({ kind: 'short', status: 'ok', text: '【剧情回顾】他们在雨夜相遇。', action_id: '' });
    const rows = (await db().query('SELECT seq,role FROM messages WHERE conversation_id=$1 ORDER BY seq', [id])).rows;
    // 开场白不是一轮；五轮是 10 条消息。
    expect([block.from_seq, block.through_seq]).toEqual([rows.find((m: any) => m.role === 'user').seq, rows.at(-1).seq]);
    expect(memoryCalls()).toHaveLength(1);
    const call = memoryCalls()[0].body;
    expect(call.messages[0].content).toContain('【剧情回顾】');
    expect(call.messages[1].content).toContain('第1句话');
    // 整理的请求与主答一样经输入（当前内容、上下文）与输出检测。
    const memoryChecks = client.operations(checks).filter(item => item.request_id !== undefined && item.text.includes('第1句话') === false && item.direction === 'output' && item.text.includes('剧情回顾'));
    expect(memoryChecks.length).toBeGreaterThanOrEqual(1);
    expect(client.operations(checks).filter(item => item.text.includes('第3句话') && item.input_attribution === 'current_user').length).toBeGreaterThanOrEqual(2);
    expect((await memoryJobs(id))[0]).toMatchObject({ status: 'completed', result: { memory: 'written', kind: 'short' } });
    // 下一轮：块替代已覆盖的原文。
    await turn(business, id, '第6句话');
    const request = mainCalls().at(-1)!.body.messages;
    expect(request[0].content).toContain('"memory_blocks":["【剧情回顾】他们在雨夜相遇。"]');
    expect(JSON.stringify(request.slice(1))).not.toContain('第1句话');
    expect(request.at(-1)).toMatchObject({ role: 'user', content: '第6句话' });
    // 同一个块不会再整理：第 6 轮不满一个周期。
    await sleep(500);
    expect(memoryCalls()).toHaveLength(1);
    expect(await blocks(id)).toHaveLength(1);
    // 读取接口：块按序号排列，没有变化的块不是 stale；块的文本只给自己的会话。
    const listed = await business.read(`/conversations/${id}/memory`);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ id: block.id, kind: 'short', status: 'ok', text: block.text, stale: false });
    expect(JSON.stringify(listed)).not.toContain('source_hash');
    // 回滚到块覆盖的范围里：块里的原文已变，块不再使用，原文回到历史里，且不会被再整理一遍。
    const messages = (await business.read(`/conversations/${id}/messages?limit=50`)).items;
    const target = messages.find((m: any) => m.role === 'user' && m.content === '第3句话');
    const current = await business.read(`/conversations/${id}`);
    await business.write(`/conversations/${id}/rollback`, 'POST', { revision: current.revision, message_id: target.id });
    expect((await business.read(`/conversations/${id}/memory`)).items[0].stale).toBe(true);
    await turn(business, id, '回滚后的话');
    const after = mainCalls().at(-1)!.body.messages;
    expect(after[0].content).not.toContain('memory_blocks');
    expect(JSON.stringify(after)).toContain('第1句话');
    await sleep(500);
    expect(memoryCalls()).toHaveLength(1);
  }, 180_000);
  test('整理失败（被护栏拒绝）的段跳过：不留文本、不重试、原文留在历史里，后面的段照常整理，主答不受影响', async () => {
    const { business, id } = await start();
    const bad = summary('违规的摘要内容');
    client.rejected.add(bad);
    summaries = [bad, summary('【剧情回顾】第二段。')];
    const before = memoryCalls().length;
    for (let i = 1; i <= 5; i++) {
      const result = await turn(business, id, `甲${i}`);
      expect(result.message.text).toContain('好的');
    }
    const skipped = await until(async () => (await blocks(id))[0], '跳过的段');
    expect(skipped).toMatchObject({ kind: 'short', status: 'skipped', text: '' });
    expect(memoryCalls().length - before).toBe(1);
    expect((await memoryJobs(id))[0]).toMatchObject({ status: 'completed', result: { memory: 'skipped' } });
    // 被拒文本不进入任何响应；下一轮的上下文仍带着跳过段的原文，没有块。
    await turn(business, id, '甲6');
    const request = mainCalls().at(-1)!.body.messages;
    expect(JSON.stringify(request)).toContain('甲1');
    expect(request[0].content).not.toContain('memory_blocks');
    await sleep(500);
    expect(memoryCalls().length - before).toBe(1);
    for (let i = 7; i <= 10; i++) await turn(business, id, `甲${i}`);
    const second = await until(async () => (await blocks(id)).find((b: any) => b.status === 'ok'), '第二段');
    expect(second.text).toBe('【剧情回顾】第二段。');
    expect(second.from_seq).toBeGreaterThan(skipped.through_seq);
    client.rejected.delete(bad);
  }, 240_000);
  test('三个相邻的短期块合并为长期块；之后的上下文只带长期块', async () => {
    const { business, id } = await start();
    summaries = [summary('【剧情回顾】甲段。'), summary('【剧情回顾】乙段。'), summary('【剧情回顾】丙段。'), summary('【剧情回顾】甲乙丙合并。')];
    for (let i = 1; i <= 15; i++) await turn(business, id, `丙${i}`);
    const long = await until(async () => (await blocks(id)).find((b: any) => b.kind === 'long'), '长期块', 40);
    const all = await blocks(id);
    // 同一起点时长期块排在前面。
    expect(all.map((b: any) => [b.kind, b.status])).toEqual([['long', 'ok'], ['short', 'ok'], ['short', 'ok'], ['short', 'ok']]);
    expect(long).toMatchObject({ text: '【剧情回顾】甲乙丙合并。', from_seq: all[1].from_seq, through_seq: all[3].through_seq });
    const longCall = memoryCalls().at(-1)!.body;
    expect(longCall.messages[1].content).toContain('甲段');
    expect(longCall.messages[1].content).toContain('丙段');
    await turn(business, id, '丙16');
    const request = mainCalls().at(-1)!.body.messages;
    expect(request[0].content).toContain('"memory_blocks":["【剧情回顾】甲乙丙合并。"]');
    expect(JSON.stringify(request)).not.toContain('丙1"');
  }, 300_000);
});
const ledger = () => client.fixture.db.schema + '_billing';
const quoteOf = async (business: any, model: string) => {
  const quote = (await business.read('/chat-turns/quotes?model=' + model)).items.find((item: any) => item.model === model);
  return { model, revision: quote.revision, purpose_revision: quote.purpose_revision, max_charge: quote.max_charge, rule_version: 2 };
};
const available = async (business: any) => Number((await business.read('/wallet/sources?view=balances')).available);
const shortOrders = async () => (await db().query(`SELECT action_id,state,price,request_id,reason FROM ${ledger()}.chat_turns WHERE operation='short' ORDER BY created_at`)).rows;
const paidTurns = async (business: any, id: string, label: string, count: number) => { for (let i = 1; i <= count; i++) await turn(business, id, `${label}${i}`, await quoteOf(business, MODEL)); };
describe('子单与计费', () => {
  test('定价模型的短期块按用途价格建子单，块写入、任务完成后结算；失败的段释放，不收费', async () => {
    const { business, id } = await start(MODEL);
    const orders = (await shortOrders()).length;
    const start0 = await available(business);
    summaries = [summary('【剧情回顾】收费的一段。')];
    await paidTurns(business, id, '丁', 5);
    const block = await until(async () => (await blocks(id))[0], '收费的块');
    const order = await until(async () => (await shortOrders())[orders]?.state === 'charged' && (await shortOrders())[orders], '子单结算');
    expect(order).toMatchObject({ state: 'charged', price: String(P) });
    expect(block.action_id).toBe(order.action_id);
    expect(order.request_id).toStartWith('memory:short:' + id);
    // 5 个回合每个 1 点，一个短期块 1 点。
    expect(start0 - await available(business)).toBe(6 * P);
    const entry = (await db().query(`SELECT amount::text,reason,metadata FROM ${ledger()}.entries WHERE operation_id=$1`, ['chat:end:' + order.action_id])).rows[0];
    expect(entry).toMatchObject({ amount: String(-P), reason: 'chat_turn', metadata: { action_id: order.action_id, operation: 'short' } });
    // 失败的段：块不写文本，子单释放，钱包只少了回合的钱。
    const bad = summary('违规的收费摘要');
    client.rejected.add(bad);
    summaries = [bad];
    const mid = await available(business);
    await paidTurns(business, id, '戊', 5);
    const skipped = await until(async () => (await blocks(id)).find((b: any) => b.status === 'skipped'), '跳过的段');
    expect(skipped.text).toBe('');
    const released = await until(async () => (await shortOrders())[orders + 1]?.state === 'released' && (await shortOrders())[orders + 1], '子单释放');
    expect(released.reason).toBe('memory_skipped');
    expect(mid - await available(business)).toBe(5 * P);
    expect((await business.read('/wallet/sources?view=balances')).reserved).toBe('0');
    client.rejected.delete(bad);
  }, 300_000);
  test('电量不够付块的时候不写块、不调模型，之后补足电量，新发言接续整理', async () => {
    const poor = await registerPlayer(client, 'memory-poor', createBrowser(client.fixture.base));
    await client.fund(poor.session.account_id, 5.5 * P);
    const { business } = await poor.as();
    const work = await business.write('/works', 'POST', { kind: 'character', name: '陆时穷' + sequence++, content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
    const conv = await business.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model: MODEL });
    const calls = memoryCalls().length;
    await paidTurns(business, conv.id, '己', 5);
    const job = await until(async () => (await memoryJobs(conv.id))[0]?.status === 'completed' && (await memoryJobs(conv.id))[0], '被拒的整理任务');
    expect(job.result).toMatchObject({ memory: 'unbilled', code: 'insufficient_balance' });
    expect(await blocks(conv.id)).toHaveLength(0);
    expect(memoryCalls()).toHaveLength(calls);
    const owner = (await db().query('SELECT tenant_id, upstream_user_id FROM accounts WHERE id=$1', [poor.session.account_id])).rows[0];
    await db().query(`SELECT ${ledger()}.adjust($1,$2,'top-up-memory',$3,'test')`, [owner.tenant_id, owner.upstream_user_id, 5 * P]);
    summaries = [summary('【剧情回顾】补足电量之后。')];
    await turn(business, conv.id, '己6', await quoteOf(business, MODEL));
    const block = await until(async () => (await blocks(conv.id))[0], '接续的块');
    expect(block.status).toBe('ok');
    expect(memoryCalls().length - calls).toBe(1);
  }, 300_000);
});
