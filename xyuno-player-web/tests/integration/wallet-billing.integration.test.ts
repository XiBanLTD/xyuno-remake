// 批 2 钱包与计费 × 真实本地 v1 Client：运营发布用途价格与权益，玩家端读报价、带 chat_quote 发回合，
// 回合原单按四类余额扣费、失败释放，FREE 次数与签到按北京时间 04:00，别的账号读不到原单。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, MODEL, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
const P = 1_000_000;
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>, other: Awaited<ReturnType<typeof registerPlayer>>;
const root = { actor: 'root' };
const publish = (path: string, body: unknown) => client.fixture.call('POST', '/admin/v1/product/' + path, body, root);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const reply = (text: string) => `<narration>雨还在下。</narration><message who="陆时">${text}</message>`;
let sequence = 0;
async function conversation(who = player, model: string = MODEL) {
  const { business } = await who.as();
  const work = await business.write('/works', 'POST', { kind: 'character', name: '陆时' + sequence++, content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  const conv = await business.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model });
  return { business, conv };
}
const send = (business: any, conv: { id: string; revision: number }, text: string, id: string, quote?: unknown) =>
  business.task(`/conversations/${conv.id}/turns`, { expected_revision: conv.revision, input: { text }, audio: false, ...(quote ? { chat_quote: quote } : {}) }, id);
const quoteOf = async (business: any, model: string, extra: Record<string, unknown> = {}) => {
  const quote = (await business.read('/chat-turns/quotes?model=' + model)).items.find((item: any) => item.model === model);
  return { model, revision: quote.revision, purpose_revision: quote.purpose_revision, max_charge: quote.max_charge, rule_version: 2, ...extra };
};
const balances = async (business: any) => await business.read('/wallet/sources?view=balances');
/** 任务到终态后，原单随即被决定；两者之间读余额还能看到预留。 */
const decided = async (business: any, id: string) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const order = await business.read('/chat-turns/' + id);
    if (order.state !== 'reserved') return order;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('原单没有被决定');
};
beforeAll(async () => {
  client = await startChatClient('player_wallet_billing', { freeModel: true });
  player = await registerPlayer(client, 'wallet-billing', createBrowser(client.fixture.base));
  other = await registerPlayer(client, 'wallet-other');
  await client.fund(player.session.account_id, 10 * P);
}, 120_000);
describe('运营发布之前', () => {
  test('回合不报价、不建单，钱包不动', async () => {
    const { business, conv } = await conversation();
    const id = crypto.randomUUID();
    const task = await send(business, conv, '你好', id, { model: MODEL, revision: 0, purpose_revision: 1, max_charge: 0, rule_version: 2 });
    await business.wait(task);
    expect(await failure(() => business.read('/chat-turns/' + id))).toMatchObject({ status: 404 });
    expect(await balances(business)).toMatchObject({ available: String(10 * P), reserved: '0' });
    expect((await business.read('/chat-turns/quotes')).items).toEqual([]);
  }, 120_000);
});
describe('用途价格与回合原单', () => {
  test('发布后报价可读，带冻结版本的回合按双价混合扣费，之后改价不影响已建单', async () => {
    const version = await publish('purpose-prices', { expected_revision: 0, rules: [
      { purpose: 'turn', model: MODEL, price: 2 * P, free_price: P, allow_free: true },
      { purpose: 'candidate', model: MODEL, price: P, free_price: 0, allow_free: false }] });
    expect(version.revision).toBe(1);
    await client.fixture.db.query(`SELECT ${client.fixture.db.schema}_billing.adjust_free($1,$2,'free-gift',$3,'gift')`, [(await player.as()).account?.tenant_id ?? 'tenant-a', await upstream(player), 1 * P]);
    const { business, conv } = await conversation();
    const quote = await quoteOf(business, MODEL, { general_limit: 2 * P });
    expect(quote).toMatchObject({ purpose_revision: 1, max_charge: 2 * P });
    const full = (await business.read('/chat-turns/quotes?model=' + MODEL)).items.find((item: any) => item.model === MODEL);
    expect(full).toMatchObject({ available: true, prices: { turn: 2 * P, candidate: P }, free_prices: { turn: P, candidate: 0 }, charge_modes: { turn: 'free_first', candidate: 'general_only' } });
    expect(full.wallet_free_available).toBe(P);
    const id = crypto.randomUUID();
    const task = await send(business, conv, '你好', id, quote);
    // 价格在回合排队后被运营改了：原单仍是确认时的版本。
    await publish('purpose-prices', { expected_revision: 1, rules: [{ purpose: 'turn', model: MODEL, price: 5 * P, free_price: P, allow_free: true }] });
    await business.wait(task);
    const order = await decided(business, id);
    // 免费电量足够时按免费单价付：一轮 1 点免费电量，通用电量不动。
    expect(order).toMatchObject({ state: 'charged', price: 2 * P, free_price: P, general_share: 0, free_share: P, purpose_revision: 1, operation: 'turn' });
    expect(await balances(business)).toMatchObject({ available: String(10 * P), free_available: '0', reserved: '0', free_reserved: '0' });
    const timeline = (await business.read('/wallet/entries?view=timeline&category=consumption')).items;
    expect(timeline[0]).toMatchObject({ source_type: 'points', category: 'consumption', kind: 'chat', confirmed_delta: '0', free_confirmed_delta: '-1' });
    expect(client.provider.calls.length).toBeGreaterThan(0);
  }, 120_000);
  test('没有报价或报价的版本已过期：409，供应商不被调用，没有原单', async () => {
    const { business, conv } = await conversation();
    const calls = client.provider.calls.length;
    const quote = await quoteOf(business, MODEL);
    for (const body of [undefined, { ...quote, purpose_revision: 1 }, { ...quote, max_charge: 1 }]) {
      const error = await failure(() => send(business, conv, '你好', crypto.randomUUID(), body));
      expect([error?.status, error?.code]).toEqual([409, 'chat_price_changed']);
    }
    expect(client.provider.calls.length).toBe(calls);
  }, 120_000);
  test('同键重放只一单；响应丢失后按原键查询；原单别的账号读不到', async () => {
    const { business, conv } = await conversation();
    const quote = await quoteOf(business, MODEL, { general_limit: 5 * P });
    const id = crypto.randomUUID(), before = (await balances(business)).available;
    const first = await send(business, conv, '重放', id, quote);
    const again = await business.write(`/conversations/${conv.id}/turns`, 'POST', { expected_revision: conv.revision, input: { text: '重放' }, audio: false, chat_quote: quote }, id);
    expect(again.id).toBe(first.id);
    await business.wait(first);
    await decided(business, id);
    expect(Number(before) - Number((await balances(business)).available)).toBe(5 * P);
    const peer = (await other.as()).business;
    expect((await failure(() => peer.read('/chat-turns/' + id)))?.status).toBe(404);
  }, 120_000);
  test('回合失败（输出被护栏拒绝）释放预留，余额不变', async () => {
    const { business, conv } = await conversation();
    const quote = await quoteOf(business, MODEL, { general_limit: 5 * P });
    const rejected = reply('这段回复会被护栏拒绝。');
    client.rejected.add(rejected);
    const previous = client.provider.reply;
    client.provider.reply = () => rejected;
    const before = await balances(business);
    try {
      const id = crypto.randomUUID();
      const error = await failure(async () => business.wait(await send(business, conv, '你好', id, quote)));
      expect(error?.code).toBe('inference_moderation_unconfirmed');
      expect(await decided(business, id)).toMatchObject({ state: 'released', reason: 'failed' });
    } finally { client.provider.reply = previous; client.rejected.delete(rejected); }
    expect(await balances(business)).toMatchObject({ available: before.available, reserved: '0' });
  }, 120_000);
  test('余额不够：402 带原单与所需金额，没有任务被排队', async () => {
    const { business, conv } = await conversation(other);
    await publish('purpose-prices', { expected_revision: 2, rules: [{ purpose: 'turn', model: MODEL, price: 5 * P, free_price: 0, allow_free: false }] });
    const quote = await quoteOf(business, MODEL);
    const error = await failure(() => send(business, conv, '没钱', crypto.randomUUID(), quote));
    expect([error?.status, error?.code]).toEqual([402, 'insufficient_balance']);
    expect((await business.read(`/conversations/${conv.id}/messages?limit=10&after_seq=0`)).items.map((m: any) => m.role)).toEqual(['assistant']);
  }, 120_000);
});
const upstream = async (who: typeof player) => (await client.fixture.db.query('SELECT upstream_user_id FROM accounts WHERE id=$1', [who.session.account_id])).rows[0].upstream_user_id as string;
describe('每日权益：FREE 次数与签到', () => {
  test('发布后免费模型每日有次数，用完 409，签到入限时通用批次，到期为次日北京时间 04:00', async () => {
    const policy = await publish('benefits', { expected_revision: 0, daily_plan: true, opening: 0, daily: 20, free_rounds: 2, tiers: [] });
    expect(policy).toMatchObject({ revision: 1, daily_plan: true, free_rounds: 2 });
    const { business, conv } = await conversation(other, LINGXIN);
    const free = (await business.read('/chat-turns/quotes')).items.find((item: any) => item.model === LINGXIN);
    expect(free.daily_free).toMatchObject({ limit: 2, remaining: 2, unlimited: false, signed_in: false });
    expect(free.prices.turn).toBe(0);
    const quote = { model: LINGXIN, revision: free.revision, purpose_revision: free.purpose_revision, max_charge: 0, rule_version: 2 };
    let current = conv;
    for (const text of ['一', '二']) {
      const turnId = crypto.randomUUID();
      const done = await business.wait(await send(business, current, text, turnId, quote));
      await decided(business, turnId);
      current = { ...current, revision: done.revision ?? (await business.read('/conversations/' + conv.id)).revision };
    }
    const denied = await failure(() => send(business, current, '三', crypto.randomUUID(), quote));
    expect([denied?.status, denied?.code]).toEqual([409, 'free_daily_limit']);
    expect(denied?.message).toContain('04:00');
    const receipt = await business.write('/growth/checkin', 'POST', {}, crypto.randomUUID());
    expect(receipt).toMatchObject({ replay: false, points: 20, kind: 'daily' });
    expect((await business.write('/growth/checkin', 'POST', {}, crypto.randomUUID())).replay).toBe(true);
    const wallet = await business.read('/wallet/sources');
    expect(wallet).toMatchObject({ timed_general_available: '20', daily_plan: true, billing_active: true });
    expect(wallet.daily_free).toMatchObject({ used: 2, remaining: 0, signed_in: true });
    const batch = (await client.fixture.db.query(`SELECT expires_at, ${client.fixture.db.schema}_billing.next_reset(issued_at) AS reset FROM ${client.fixture.db.schema}_billing.timed_grants WHERE reason='daily_checkin'`)).rows[0];
    expect(batch.expires_at.toISOString()).toBe(batch.reset.toISOString());
    const state = await business.read('/growth/checkin');
    expect(state).toMatchObject({ signed_in: true, timezone: 'Asia/Shanghai', policy: { makeup_cost: null } });
  }, 180_000);
  test('电卡与明细读 v1：没有电卡时是空列表，电卡历史找不到时 404', async () => {
    const { business } = await other.as();
    expect(await business.read('/wallet/sources?view=turn_cards&limit=20')).toMatchObject({ items: [], total: 0, next_cursor: null });
    expect((await failure(() => business.read('/wallet/sources?view=turn_card_history&card_id=card_none')))?.status).toBe(404);
    expect((await business.read('/chat-turn-cards')).items).toEqual([]);
    const ledger = await business.read('/wallet/entries?view=timeline&limit=5');
    expect(ledger).toMatchObject({ total: expect.any(Number), range: { from: expect.any(String), before: expect.any(String) } });
    expect(ledger.items.every((row: any) => row.source_type === 'points')).toBe(true);
  }, 120_000);
});
