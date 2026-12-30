// 1-7 沙箱钱包 × 真实本地 v1 Client：商品、沙箱下单与支付、结果未知后的原订单、退款、签到、兑换码、装扮、提现申请形成 Business 案卷。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { checkinDay, ledgerReason, points, shanghaiDay, signedToday } from '../../apps/player-web/src/services/v1-wallet';
import { acting, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>, carol: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const products: Record<string, any> = {};
const wallet = async (player: typeof alice) => (await as(player).read('/commerce/wallet')) as { available: number; held: number; balance: number; units_per_point: number; mode: string };
const ledger = async (player: typeof alice) => (await as(player).read('/commerce/ledger?limit=50')).items as any[];
const pay = (player: typeof alice, order: { id: string }) => as(player).write('/commerce/orders/' + order.id + '/pay-sandbox', 'POST', {});
beforeAll(async () => {
  client = await startClient('player_wallet', { business: true });
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
  carol = await registerPlayer(client, 'carol');
  // 分账商品的受益人必须是已批准的创作者：申请形成 Business 工单，批准后才能建商品。
  const flow = await client.admin('POST', 'workflows', { tenant_id: 'tenant-a', source: 'creator', domain: 'creator', config: { name: 'creator', reviewers: ['operator-root'], actions: ['approve'], reasons: ['复核'], checks: [] } });
  await client.admin('POST', 'workflows/' + flow.id + '/publish', { revision: flow.revision });
  const application = await as(alice).write('/creator/applications', 'POST', { statement: '长期创作角色卡' }, randomUUID());
  const waiting = (await client.admin('GET', 'work-orders?limit=100&source=creator')).items.find((row: any) => row.case_id === application.id);
  const detail = await client.admin('GET', 'work-orders/' + waiting.id);
  await client.admin('POST', 'work-orders/' + detail.id + '/decide', { revision: detail.revision, conclusion: 'approved', reason: '通过' });
  products.credits = await client.admin('POST', 'catalog', { name: '电量包', kind: 'credits', price: 0, config: { credits: 20_000_000 } });
  products.membership = await client.admin('POST', 'catalog', { name: '月卡', kind: 'membership', price: 5_000_000, config: { days: 30 } });
  products.decoration = await client.admin('POST', 'catalog', { name: '天空主题', kind: 'decoration', price: 1_000_000, config: { slot: 'theme', value: 'sky' } });
  products.revenue = await client.admin('POST', 'catalog', { name: '创作者分账月卡', kind: 'membership', price: 4_000_000, config: { days: 1 }, beneficiary_id: alice.session.account_id, share_bps: 5000 });
}, 180_000);
describe('玩家端的钱包假设', () => {
  test('产品能力：沙箱支付可用且不是真实收付款；钱包是单一余额，单位为微积分', async () => {
    const capabilities = await as(bob).read('/product/capabilities');
    expect(capabilities.payments).toEqual({ mode: 'sandbox', available: true, real_payment: false, real_withdrawal: false });
    // 玩家端的"购买"与"积分明细与订单"入口依赖 /capabilities 里的 business.payments.available，v1 的同名路由已按这条返回。
    expect((await as(bob).read('/capabilities')).business.payments.available).toBe(true);
    expect(await wallet(bob)).toMatchObject({ available: 0, held: 0, balance: 0, units_per_point: 1_000_000, mode: 'sandbox' });
    expect(points(20_000_000)).toBe('20');
    expect(points(1_500_000)).toBe('1.5');
  }, 120_000);
  test('没有配置商户时（沙箱模式）：真实支付的目录为空、订单列表为空、下单被拒绝，沙箱订单不受影响', async () => {
    expect(await as(bob).read('/points/packs?client=h5')).toMatchObject({ items: [], first_recharge_used: false, pending_first_orders: [] });
    expect((await as(bob).read('/points/memberships?client=h5')).items).toEqual([]);
    for (const path of ['/points/orders?limit=20', '/points/membership-orders?limit=20']) expect((await as(bob).read(path)).items).toEqual([]);
    const refusal = await failure(() => as(bob).write('/points/orders', 'POST', { sku: 'pack6', expected_revision: 1, payment: { channel: 'wechat', client: 'qr' } }, randomUUID()));
    expect([refusal?.status, refusal?.code]).toEqual([409, 'offer_changed']);
    expect((await as(bob).read('/capabilities')).business.payments).toMatchObject({ mode: 'sandbox', real_payment: false });
  }, 120_000);
  test('批 2 的钱包视图在运营未发布时：读得到空钱包，签到与每日任务提示未启用', async () => {
    expect((await as(bob).read('/wallet/sources')).billing_active).toBe(false);
    expect(await as(bob).read('/wallet/sources?view=balances')).toMatchObject({ available: '0', free_available: '0', timed_general_available: '0', refund_review_required: false });
    expect((await as(bob).read('/wallet/entries?view=timeline')).items).toEqual([]);
    expect((await as(bob).read('/chat-turns/quotes')).items).toEqual([]);
    expect((await failure(() => as(bob).write('/growth/checkin', 'POST', {}, randomUUID())))?.code).toBe('reward_unavailable');
    expect((await failure(() => as(bob).read('/points/daily-tasks')))?.code).toBe('reward_unavailable');
  }, 120_000);
});
describe('商品、下单与沙箱支付', () => {
  let order: any;
  test('商品目录：三类商品，标明沙箱与非真实支付', async () => {
    const catalog = await as(bob).read('/commerce/catalog?limit=30');
    expect(catalog).toMatchObject({ payment_mode: 'sandbox', real_payment: false });
    expect(catalog.items.map((row: any) => [row.name, row.kind]).sort()).toEqual([['创作者分账月卡', 'membership'], ['天空主题', 'decoration'], ['月卡', 'membership'], ['电量包', 'credits']].sort());
  }, 120_000);
  test('同一个 Idempotency-Key 重放下单只生成一单', async () => {
    const key = randomUUID();
    order = await as(bob).write('/commerce/orders', 'POST', { product_id: products.credits.id }, key);
    expect(order).toMatchObject({ status: 'pending', product_id: products.credits.id, payment_mode: 'sandbox' });
    expect((await as(bob).write('/commerce/orders', 'POST', { product_id: products.credits.id }, key)).id).toBe(order.id);
    expect((await as(bob).read('/commerce/orders?limit=30')).items.filter((row: any) => row.product_id === products.credits.id)).toHaveLength(1);
  }, 120_000);
  test('支付响应丢失后"继续此订单"：同一订单再次支付只入账一次', async () => {
    bob.browser.loseResponse((method, url) => method === 'POST' && url.includes('/pay-sandbox'));
    await as(bob).read('/me');
    const lost = await failure(() => pay(bob, order));
    expect(lost?.code).toBe('connection_error');
    // 服务端已执行：钱包已到账。玩家端不会自动重复购买，只提供"继续此订单"。
    expect((await wallet(bob)).available).toBe(20_000_000);
    const resumed = await pay(bob, order);
    expect(resumed).toMatchObject({ id: order.id, status: 'paid', real_payment: false });
    expect((await wallet(bob)).available).toBe(20_000_000);
    expect((await ledger(bob)).filter(row => row.reason === 'sandbox_topup')).toHaveLength(1);
    expect(ledgerReason('sandbox_topup')).toBe('沙箱充值');
  }, 120_000);
  test('并发支付同一订单：只扣一次', async () => {
    const membership = await as(bob).write('/commerce/orders', 'POST', { product_id: products.membership.id }, randomUUID());
    const results = await Promise.all([pay(bob, membership), pay(bob, membership), pay(bob, membership)]);
    expect(results.every(row => row.status === 'paid')).toBe(true);
    expect((await wallet(bob)).available).toBe(15_000_000);
    expect(await as(bob).read('/commerce/memberships')).toMatchObject({ active: true });
    expect((await ledger(bob)).filter(row => row.reason === 'sandbox_purchase')).toHaveLength(1);
  }, 120_000);
  test('余额不足：支付失败、订单保留，补足后用原订单继续支付', async () => {
    const pending = await as(carol).write('/commerce/orders', 'POST', { product_id: products.membership.id }, randomUUID());
    const refused = await failure(() => pay(carol, pending));
    expect([refused?.status, refused?.code]).toEqual([402, 'insufficient_balance']);
    expect((await as(carol).read('/commerce/orders?limit=30')).items.find((row: any) => row.id === pending.id).status).toBe('pending');
    const code = await client.admin('POST', 'cdk', { amount: 6_000_000, max_uses: 1 });
    const redeemed = await as(carol).write('/commerce/cdk/redeem', 'POST', { code: code.code });
    expect(redeemed).toMatchObject({ redeemed: true });
    expect(Number(redeemed.amount)).toBe(6_000_000);
    // 同一兑换码再次兑换：返回原结果，不重复入账；不存在的码 404。
    expect(await as(carol).write('/commerce/cdk/redeem', 'POST', { code: code.code })).toMatchObject({ replay: true });
    expect((await failure(() => as(carol).write('/commerce/cdk/redeem', 'POST', { code: 'not-a-code' })))?.status).toBe(404);
    expect((await wallet(carol)).available).toBe(6_000_000);
    expect((await pay(carol, pending)).status).toBe('paid');
    expect((await wallet(carol)).available).toBe(1_000_000);
    expect((await ledger(carol)).map(row => row.reason).sort()).toEqual(['cdk_redeem', 'sandbox_purchase']);
  }, 120_000);
  test('他人的订单读写得到 404', async () => {
    expect((await failure(() => pay(alice, order)))?.status).toBe(404);
    expect((await as(alice).read('/commerce/orders?limit=30')).items.map((row: any) => row.id)).not.toContain(order.id);
  }, 120_000);
  test('充值订单的沙箱退款：扣回积分；同一订单再次退款返回原结果', async () => {
    const extra = await as(alice).write('/commerce/orders', 'POST', { product_id: products.credits.id }, randomUUID());
    await pay(alice, extra);
    expect((await wallet(alice)).available).toBe(20_000_000);
    const refund = await as(alice).write('/commerce/orders/' + extra.id + '/refund', 'POST', {});
    expect(refund).toMatchObject({ status: 'refunded', real_payment: false });
    expect((await wallet(alice)).available).toBe(0);
    expect(await as(alice).write('/commerce/orders/' + extra.id + '/refund', 'POST', {})).toMatchObject({ status: 'refunded', replay: true });
    expect((await wallet(alice)).available).toBe(0);
    expect(ledgerReason('sandbox_topup_refund')).toBe('沙箱充值退款');
  }, 120_000);
});
describe('装扮', () => {
  test('购买、装配与卸下；同一装扮不能重复拥有', async () => {
    const order = await as(bob).write('/commerce/orders', 'POST', { product_id: products.decoration.id }, randomUUID());
    expect((await pay(bob, order)).status).toBe('paid');
    const item = (await as(bob).read('/commerce/inventory?limit=30')).items[0];
    expect(item.equipped).toBeFalsy();
    expect((await as(bob).write('/commerce/inventory/' + item.id + '/equip', 'POST', { equipped: true })).equipped).toBe(true);
    expect((await as(bob).read('/commerce/inventory?limit=30')).items[0].equipped).toBe(true);
    expect((await as(bob).write('/commerce/inventory/' + item.id + '/equip', 'POST', { equipped: false })).equipped).toBe(false);
    const again = await as(bob).write('/commerce/orders', 'POST', { product_id: products.decoration.id }, randomUUID());
    expect((await failure(() => pay(bob, again)))?.code).toBe('already_owned');
    // 他人的装扮不能装配。
    expect((await failure(() => as(alice).write('/commerce/inventory/' + item.id + '/equip', 'POST', { equipped: true })))?.status).toBe(404);
  }, 120_000);
});
describe('签到', () => {
  test('每天一次：第二次返回原记录，积分只入账一次；玩家端据记录判断"今日已签到"', async () => {
    const actor = as(carol);
    const before = (await wallet(carol)).available;
    expect(signedToday((await actor.read('/commerce/checkins?limit=7')).items)).toBe(false);
    const receipt = await actor.write('/commerce/checkins', 'POST', {});
    expect(Number(receipt.amount)).toBe(1_000_000);
    expect(checkinDay(receipt)).toBe(shanghaiDay());
    const again = await actor.write('/commerce/checkins', 'POST', {});
    expect(again).toMatchObject({ replay: true });
    expect((await wallet(carol)).available).toBe(before + 1_000_000);
    const read = await actor.read('/commerce/checkins?limit=7');
    expect(read.timezone).toBe('Asia/Shanghai');
    expect(read.items).toHaveLength(1);
    expect(signedToday(read.items)).toBe(true);
    expect((await ledger(carol)).filter(row => row.reason === 'daily_checkin')).toHaveLength(1);
  }, 120_000);
  test('签到响应丢失：读回记录得知已到账，不重复领取', async () => {
    const actor = as(bob);
    carol.browser.use();
    bob.browser.loseResponse((method, url) => method === 'POST' && url.endsWith('/commerce/checkins'));
    await actor.read('/me');
    expect((await failure(() => actor.write('/commerce/checkins', 'POST', {})))?.code).toBe('connection_error');
    expect(signedToday((await actor.read('/commerce/checkins?limit=7')).items)).toBe(true);
    expect((await ledger(bob)).filter(row => row.reason === 'daily_checkin')).toHaveLength(1);
  }, 120_000);
});
describe('邀请与活动', () => {
  test('邀请：邀请码、人数与按被邀请人领取；邀请页的一键领取（all）在没有可领奖励时返回未领取', async () => {
    const invite = await as(bob).read('/growth/invite?limit=30');
    expect(invite).toMatchObject({ invited_count: 0, inviter_id: null });
    expect(invite.code).toMatch(/^[0-9a-f]{12}$/);
    expect(invite.pending).toBeUndefined();
    expect(await as(bob).write('/growth/invite/claim', 'POST', { all: true })).toEqual({ claimed: false, awarded: 0 });
    expect((await failure(() => as(bob).write('/growth/invite/claim', 'POST', { all: false })))?.code).toBe('invalid_invitation');
  }, 120_000);
  test('活动：没有进行中的活动时列表为空', async () => {
    expect((await as(bob).read('/growth/activities?limit=30')).items).toEqual([]);
  }, 120_000);
});
describe('收益与提现申请', () => {
  test('创作者分账收益结算后可申请提现，申请形成 Business 案卷，驳回后积分退回', async () => {
    const buyer = bob;
    const order = await as(buyer).write('/commerce/orders', 'POST', { product_id: products.revenue.id }, randomUUID());
    await pay(buyer, order);
    const earnings = await as(alice).read('/commerce/earnings?limit=30');
    expect(earnings).toMatchObject({ pending: '2000000', settled: '0', mode: 'sandbox' });
    const row = earnings.items[0];
    await client.fixture.db.query("UPDATE product_earnings SET available_at=now()-interval '1 second' WHERE id=$1", [row.id]);
    await client.admin('POST', 'earnings/' + row.id + '/settle', {});
    const settled = await as(alice).read('/commerce/earnings?limit=30');
    // 结算入账到钱包；可提现为已结算收益与可用余额的较小值。
    expect(settled).toMatchObject({ settled: '2000000', pending: '0', withdrawable: 2_000_000 });
    const balance = (await wallet(alice)).available;
    expect((await failure(() => as(alice).write('/commerce/withdrawals', 'POST', { amount: 9_000_000 })))?.code).toBe('insufficient_earnings');
    const application = await as(alice).write('/commerce/withdrawals', 'POST', { amount: 1_500_000 });
    expect(application).toMatchObject({ status: 'pending', real_withdrawal: false });
    expect((await wallet(alice)).available).toBe(balance - 1_500_000);
    // Business：案卷出现，驳回后 Client 退回积分。
    const archived = (await client.admin('GET', 'withdrawals?limit=30')).items.find((item: any) => item.id === application.id);
    expect(archived).toMatchObject({ status: 'pending', amount: '1500000' });
    await client.admin('POST', 'withdrawals/' + application.id + '/decision', { status: 'rejected', reason: '沙箱驳回' });
    expect((await wallet(alice)).available).toBe(balance);
    const listed = (await as(alice).read('/commerce/withdrawals?limit=30')).items.find((item: any) => item.id === application.id);
    expect(listed).toMatchObject({ status: 'rejected' });
    expect(ledgerReason('sandbox_withdrawal_rejected')).toBe('沙箱提现退回');
  }, 120_000);
});
