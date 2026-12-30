// 批 3 支付 × 真实本地 v1 Client（商户已开放，微信与支付宝由离线平台桩应答）：玩家端的充电中心、会员与订单页读写的全部接口。
// 目录随页面不同、下单同键重放、取码、轮询、验签后才入账、重放只入账一次、错额与验签失败不动订单、结果未知时保留原单、
// 历史按窗口读、注册好友码与邀请奖励。除本机外的主机一律被拒绝（见 payment-harness）。
import { beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { merchantPayments, routeAvailable } from '../../packages/web-shared/src/v1023';
import { validAlipayPage } from '../../apps/player-web/src/services/payment-qr';
import { inviteView } from '../../apps/player-web/src/services/v1-invite';
import { acting, registerPlayer } from './client-harness';
import { P, offer, startPaymentClient, type PaymentClient } from './payment-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: PaymentClient;
let alice: Awaited<ReturnType<typeof registerPlayer>>, bob: Awaited<ReturnType<typeof registerPlayer>>, carol: Awaited<ReturnType<typeof registerPlayer>>;
const actors = new Map<unknown, ReturnType<typeof acting>>();
const as = (player: typeof alice) => actors.get(player) ?? (actors.set(player, acting(player)), actors.get(player)!);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const wechatBody = (sku = 'pack6', revision = 1) => ({ sku, expected_revision: revision, payment: { channel: 'wechat', client: 'qr' } });
const aliBody = (sku = 'pack6', revision = 1) => ({ sku, expected_revision: revision, payment: { channel: 'alipay', client: 'qr' } });
const desktop = '?client=h5&alipay_page=1';
const available = async (player: typeof alice) => Number((await as(player).read('/wallet/sources?view=balances')).available);
const order = (player: typeof alice, id: string) => as(player).read('/points/orders/' + id);
/** 平台把订单标为已付，并把同一条通知发两遍（渠道会重发同一条通知）。 */
const wechatPays = async (id: string) => {
  const number = id.slice(6);
  client.wx.pay(number);
  const notice = client.wx.notification(client.wx.successNotice(number));
  const first = await client.wechatNotify(notice);
  return { first: first.status, again: (await client.wechatNotify(notice)).status };
};
const attempt = async (id: string) => (await client.fixture.db.query('SELECT state,review,failures,issued_at FROM payment_attempts WHERE order_id=$1', [id])).rows[0];
beforeAll(async () => {
  client = await startPaymentClient('player_payments');
  alice = await registerPlayer(client, 'alice');
  bob = await registerPlayer(client, 'bob');
  carol = await registerPlayer(client, 'carol');
  await client.offers([offer('pack6'), offer('plain', { amount_minor: 1000, base_points: 10, first_bonus_points: 0, regular_bonus_points: 0 }), offer('big', { amount_minor: 3000, base_points: 30, first_bonus_points: 0, regular_bonus_points: 3, channels: ['wechat'] })]);
}, 180_000);
describe('商户支付开放后玩家端读到的能力', () => {
  test('能力报告商户模式与开放渠道；充电中心开放，沙箱的积分与会员页关闭', async () => {
    const capabilities = await as(alice).read('/capabilities');
    expect(capabilities.business.payments).toMatchObject({ mode: 'merchant', available: true, real_payment: true });
    expect(capabilities.business.payments.channels.sort()).toEqual(['alipay', 'wechat']);
    expect(merchantPayments(capabilities)).toBe(true);
    expect(routeAvailable('charging', capabilities)).toBe(true);
    expect([routeAvailable('points', capabilities), routeAvailable('membership', capabilities)]).toEqual([false, false]);
    expect((await failure(() => as(alice).write('/commerce/orders', 'POST', { product_id: 'x' }, randomUUID())))?.status).toBeGreaterThanOrEqual(400);
  }, 120_000);
  test('目录：手机页只有微信，电脑页多支付宝页面；首充档单列，复充档在列表里', async () => {
    const phone = await as(alice).read('/points/packs?client=h5&first_recharge=1');
    expect(phone.first_recharge.offer).toMatchObject({ sku: 'pack6', revision: 1, points: 8, bonus_points: 2, first_recharge: true, channel: 'merchant', channels: ['wechat'], qr_channels: ['wechat'] });
    expect(phone.first_recharge.offer.alipay_page).toBeUndefined();
    expect(phone.items.map((item: any) => item.sku).sort()).toEqual(['big', 'plain']);
    expect(phone.first_recharge_used).toBe(false);
    const wide = await as(alice).read('/points/packs' + desktop + '&first_recharge=1');
    expect(wide.first_recharge.offer).toMatchObject({ channels: ['alipay', 'wechat'], alipay_page: true });
    expect(wide.items.find((item: any) => item.sku === 'big')).toMatchObject({ channels: ['wechat'] });
    expect(wide.items.find((item: any) => item.sku === 'big').alipay_page).toBeUndefined();
  }, 120_000);
  test('另一个账号读到同样的目录，支付宝页面订单没有电脑页参数时被拒绝', async () => {
    expect((await as(bob).read('/points/packs?client=h5')).first_recharge.offer.sku).toBe('pack6');
    const error = await failure(() => as(bob).write('/points/orders', 'POST', aliBody('plain'), randomUUID()));
    expect([error?.status, error?.code]).toEqual([409, 'offer_changed']);
  }, 120_000);
});
describe('微信：下单、扫码、轮询与到账', () => {
  const key = randomUUID();
  let id: string;
  test('下单：同键重放是同一单，换内容 409，别人读不到', async () => {
    const created = await as(alice).write('/points/orders', 'POST', wechatBody(), key);
    expect(created).toMatchObject({ status: 'awaiting_payment', channel: 'wechat', payment_client: 'qr', sku: 'pack6', amount_minor: 600, points: 8, bonus_points: 2, first_recharge: true, payment_review_pending: false });
    expect(Date.parse(created.payment_deadline) - Date.now()).toBeGreaterThan(14 * 60_000);
    id = created.order_id;
    expect((await as(alice).write('/points/orders', 'POST', wechatBody(), key)).order_id).toBe(id);
    expect((await failure(() => as(alice).write('/points/orders', 'POST', wechatBody('plain'), key)))?.code).toBe('idempotency_conflict');
    expect((await failure(() => order(bob, id)))?.status).toBe(404);
    expect((await as(alice).read('/points/orders?limit=20')).items.map((row: any) => row.order_id)).toEqual([id]);
  }, 120_000);
  test('同档的普通待付单不挡住再次购买：目录仍给出首充档，原单不占位', async () => {
    const catalog = await as(alice).read('/points/packs?client=h5&first_recharge=1');
    expect(catalog.first_recharge.offer).toMatchObject({ sku: 'pack6', first_recharge: true });
    expect(catalog.pending_first_orders).toEqual([]);
    expect(catalog.first_recharge_used).toBe(false);
    expect((await as(alice).read('/points/orders/' + id)).status).toBe('awaiting_payment');
  }, 120_000);
  test('取码：先提交"可能已发出"再出站，重复取码返回已存的码，不再请求渠道', async () => {
    const code = await as(alice).write('/points/orders/' + id + '/checkout', 'POST', {});
    expect(code).toMatchObject({ kind: 'qr', channel: 'wechat', order_id: id, payment_client: 'qr' });
    expect(code.url).toMatch(/^weixin:\/\/wxpay\/bizpayurl\?pr=/);
    expect(Date.parse(code.expires_at)).toBeGreaterThan(Date.now());
    expect((await as(alice).write('/points/orders/' + id + '/checkout', 'POST', {})).url).toBe(code.url);
    expect(client.wx.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect((await attempt(id)).issued_at).not.toBeNull();
  }, 120_000);
  test('轮询：付款前同步仍是待支付；在平台付款但通知未到时同步按原号查证并到账', async () => {
    expect(await as(alice).write('/points/orders/' + id + '/sync', 'POST', {})).toMatchObject({ status: 'awaiting_payment', payment_review_pending: false });
    client.wx.pay(id.slice(6));
    // 同一订单的查证每 3 秒至多一次：把上一次查证的时刻往前挪。
    await client.fixture.db.query("UPDATE payment_attempts SET checked_at=checked_at-interval '10 seconds' WHERE order_id=$1", [id]);
    const polled = await as(alice).write('/points/orders/' + id + '/sync', 'POST', {});
    expect(polled).toMatchObject({ status: 'paid', payment_review_pending: false, payer_total_minor: 600, credited_points: '8' });
    expect(await available(alice)).toBe(8 * P);
  }, 120_000);
  test('通知重放：验签通过的同一通知再来，仍应答成功，不重复入账', async () => {
    const number = id.slice(6), notice = client.wx.notification(client.wx.successNotice(number));
    expect((await client.wechatNotify(notice)).status).toBe(204);
    expect((await client.wechatNotify(notice)).status).toBe(204);
    expect(await available(alice)).toBe(8 * P);
    expect(await order(alice, id)).toMatchObject({ status: 'paid', paid_at: expect.any(String) });
  }, 120_000);
  test('首充已用：目录里首充档变复充档（修订加 2^52、只送普赠），首充记录是原单', async () => {
    const catalog = await as(alice).read('/points/packs?client=h5&first_recharge=1');
    expect(catalog.first_recharge_used).toBe(true);
    expect(catalog.first_recharge.offer).toBeUndefined();
    const repeat = catalog.items.find((item: any) => item.sku === 'pack6');
    expect(repeat).toMatchObject({ revision: 1 + 2 ** 52, points: 7, bonus_points: 1, first_recharge: false });
    const record = await as(alice).read('/points/first-recharge-record');
    expect(record.order).toMatchObject({ order_id: id, status: 'paid', first_recharge: true, points: 8 });
    const stale = await failure(() => as(alice).write('/points/orders', 'POST', wechatBody('pack6', 1), randomUUID()));
    expect([stale?.status, stale?.code]).toEqual([409, 'quote_changed']);
  }, 120_000);
  test('复充：按目录给的修订下单并到账，只送普赠', async () => {
    const created = await as(alice).write('/points/orders', 'POST', wechatBody('pack6', 1 + 2 ** 52), randomUUID());
    expect(created).toMatchObject({ first_recharge: false, points: 7, bonus_points: 1 });
    await as(alice).write('/points/orders/' + created.order_id + '/checkout', 'POST', {});
    expect(await wechatPays(created.order_id)).toEqual({ first: 204, again: 204 });
    expect(await order(alice, created.order_id)).toMatchObject({ status: 'paid', credited_points: '7' });
    expect(await available(alice)).toBe(15 * P);
  }, 120_000);
});
describe('充电记录：按六个月窗口读，只列已到账的订单', () => {
  test('本窗口最新在前；status=paid 只含已到账；更早窗口为空；另一账号读不到', async () => {
    const now = await as(alice).read('/points/order-history?limit=20');
    expect(now).toMatchObject({ window: '0', earlier_window: null, total: 2, next_cursor: null });
    expect(now.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(now.items.map((row: any) => row.status)).toEqual(['paid', 'paid']);
    expect((await as(alice).read('/points/order-history?limit=1')).next_cursor).toBe('1');
    expect((await as(alice).read('/points/order-history?status=paid&window=1')).items).toEqual([]);
    expect((await as(bob).read('/points/order-history')).items).toEqual([]);
    expect((await failure(() => as(alice).read('/points/order-history?window=-1')))?.status).toBe(400);
    const wallet = await as(alice).read('/points/orders?limit=20&status=paid');
    expect(wallet.items).toHaveLength(2);
  }, 120_000);
});
describe('结果未知时保留原单，不换号、不凭空认定成功', () => {
  let id: string;
  test('取码的回应丢了：原单仍在，再取一次是同一个码，渠道只被请求一次', async () => {
    const created = await as(bob).write('/points/orders', 'POST', wechatBody('plain', 1), randomUUID());
    id = created.order_id;
    const before = client.wx.calls.filter(call => call.method === 'POST').length;
    bob.browser.loseResponse((method, url) => method === 'POST' && url.endsWith('/points/orders/' + id + '/checkout'));
    expect((await failure(() => as(bob).write('/points/orders/' + id + '/checkout', 'POST', {})))?.code).toBe('connection_error');
    expect(await order(bob, id)).toMatchObject({ status: 'awaiting_payment', payment_review_pending: false });
    const again = await as(bob).write('/points/orders/' + id + '/checkout', 'POST', {});
    expect(again.kind).toBe('qr');
    expect(client.wx.calls.filter(call => call.method === 'POST').length - before).toBe(1);
  }, 120_000);
  test('渠道不可达：同步不关闭订单、不改状态，失败计数增加，恢复后仍按原号查证', async () => {
    client.wx.faults.push('down');
    const result = await as(bob).write('/points/orders/' + id + '/sync', 'POST', {});
    expect(result).toMatchObject({ status: 'awaiting_payment', payment_review_pending: false, order_id: id });
    expect((await attempt(id)).failures).toBeGreaterThan(0);
    expect((await attempt(id)).state).toBe('open');
    expect(await available(bob)).toBe(0);
  }, 120_000);
  test('错额的通知：订单转待核，仍显示待支付，不入账；验签失败的通知不改任何东西', async () => {
    const number = id.slice(6);
    client.wx.pay(number, { total: 1, payer_total: 1 });
    const wrong = await client.wechatNotify(client.wx.notification(client.wx.successNotice(number, { total: 1, payer_total: 1 })));
    expect(wrong.status).toBe(409);
    const read = await order(bob, id);
    expect(read).toMatchObject({ status: 'awaiting_payment', payment_review_pending: true, paid_at: null });
    expect(read.payer_total_minor).toBeUndefined();
    expect(await available(bob)).toBe(0);
    expect((await attempt(id)).review).toBe('identity_or_amount');
    const forged = client.wx.notification(client.wx.successNotice(number), { tamper: { 'Wechatpay-Signature': 'A'.repeat(342) + '==' } });
    expect((await client.wechatNotify(forged)).status).toBe(401);
    expect(await order(bob, id)).toMatchObject({ status: 'awaiting_payment', payment_review_pending: true });
    const review = (await client.fixture.db.query('SELECT kind,status FROM payment_reviews WHERE order_id=$1', [id])).rows;
    expect(review).toEqual([{ kind: 'discrepancy', status: 'pending' }]);
  }, 120_000);
  test('待核的订单：取码与再同步都不出站，同档不能再下新单', async () => {
    const calls = client.wx.calls.length;
    expect((await as(bob).write('/points/orders/' + id + '/sync', 'POST', {})).payment_review_pending).toBe(true);
    expect((await as(bob).write('/points/orders/' + id + '/checkout', 'POST', {})).payment_review_pending).toBe(true);
    expect(client.wx.calls.length).toBe(calls);
    expect((await failure(() => as(bob).write('/points/orders', 'POST', wechatBody('plain', 1), randomUUID())))?.status).toBe(409);
    const catalog = await as(bob).read('/points/packs?client=h5');
    expect(catalog.pending_first_orders.some((row: any) => row.order_id === id && row.payment_review_pending)).toBe(true);
  }, 120_000);
});
describe('支付宝：电脑网页支付', () => {
  test('取页面地址：地址通过玩家端的校验，付款通知到账，重放只入账一次', async () => {
    const created = await as(carol).write('/points/orders' + desktop, 'POST', aliBody('plain'), randomUUID());
    expect(created).toMatchObject({ channel: 'alipay', status: 'awaiting_payment', amount_minor: 1000 });
    const action = await as(carol).write('/points/orders/' + created.order_id + '/checkout' + desktop, 'POST', {});
    expect(action).toMatchObject({ kind: 'alipay_page', channel: 'alipay', order_id: created.order_id, amount_minor: 1000 });
    expect(validAlipayPage(action, created.order_id, created.amount_minor)).toBe(true);
    expect(validAlipayPage(action, created.order_id, 999)).toBe(false);
    expect(validAlipayPage({ ...action, url: action.url.replace('openapi.alipay.com', 'evil.example') }, created.order_id, created.amount_minor)).toBe(false);
    const number = created.order_id.slice(6);
    client.ali.trades.set(number, { state: 'WAIT_BUYER_PAY', total: 1000 });
    client.ali.pay(number);
    const notice = client.ali.notification(number);
    expect(await (await client.alipayNotify(notice)).text()).toBe('success');
    expect(await (await client.alipayNotify(notice)).text()).toBe('success');
    expect(await order(carol, created.order_id)).toMatchObject({ status: 'paid', credited_points: '10', payer_total_minor: 1000 });
    expect(await available(carol)).toBe(10 * P);
    const bad = client.ali.notification(number, {}, { signKey: undefined, signType: 'RSA' });
    expect(await (await client.alipayNotify(bad)).text()).toBe('failure');
    expect(await available(carol)).toBe(10 * P);
  }, 120_000);
});
describe('会员：月卡与开通赠电', () => {
  test('发布月卡与权益后，目录给出档位、赠电与有效期；付款后生效，开通赠电只一次', async () => {
    await client.admin('POST', 'benefits', { expected_revision: 0, daily_plan: true, opening: 0, daily: 20, free_rounds: 20, tiers: [{ id: 'vip', name: '月卡', opening: 5, daily: 10, unlimited: true }] });
    await client.offers([offer('vip', { kind: 'membership', name: '月卡', amount_minor: 3000, base_points: 0, first_bonus_points: 0, regular_bonus_points: 0, days: 30 })]);
    const before = await as(bob).read('/points/memberships?client=h5');
    expect(before).toMatchObject({ membership_mode: 'by_sku', daily_plan: true, active_tiers: [], valid_until: null });
    expect(before.items[0]).toMatchObject({ sku: 'vip', duration_days: 30, purchase_allowed: true, channels: ['wechat'], free_unlimited: true });
    expect(before.items[0].reward_policy.opening.points).toBe(5);
    const open = await as(bob).read('/points/memberships?client=h5&alipay_page=1');
    expect(open.items[0].channels).toEqual(['alipay', 'wechat']);
    const created = await as(bob).write('/points/membership-orders?client=h5', 'POST', wechatBody('vip', before.items[0].revision), randomUUID());
    expect(created).toMatchObject({ kind: 'membership', membership_duration_days: 30, status: 'awaiting_payment' });
    await as(bob).write('/points/membership-orders/' + created.order_id + '/checkout', 'POST', {});
    const base = await available(bob);
    expect(await wechatPays(created.order_id)).toEqual({ first: 204, again: 204 });
    const paid = await order(bob, created.order_id);
    expect(paid).toMatchObject({ kind: 'membership', status: 'paid' });
    expect(Date.parse(paid.membership_expires_at)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect(paid.membership_rewards.opening_points).toBe(5);
    expect(await available(bob) - base).toBe(5 * P);
    const after = await as(bob).read('/points/memberships?client=h5');
    expect(after.active_tiers.map((tier: any) => tier.sku)).toEqual(['vip']);
    expect(after.current_sku).toBe('vip');
    expect((await as(bob).read('/points/membership-orders?limit=20&status=paid')).items.map((row: any) => row.order_id)).toEqual([created.order_id]);
  }, 120_000);
});
describe('注册好友码与邀请奖励', () => {
  test('注册时带好友码：绑定双方，注册赠电入账；无效好友码整个注册失败', async () => {
    await client.admin('POST', 'benefits', { expected_revision: 1, daily_plan: true, opening: 3, daily: 20, free_rounds: 20, tiers: [{ id: 'vip', name: '月卡', opening: 5, daily: 10, unlimited: true }] });
    await client.admin('POST', 'invite-policy', { tenant_id: 'tenant-a', bind_reward: 4 * P, conversation_reward: 0, enabled: true });
    const code = (await as(alice).read('/growth/invite')).code as string;
    expect(code).toMatch(/^[0-9a-f]{12}$/);
    const invited = await registerPlayer(client, 'dave', undefined, 'tenant-a', code);
    expect((await as(invited).read('/growth/invite')).inviter_id).toBe(alice.session.account_id);
    // 注册赠电与账号同一事务入账：政策里的 3 点。
    expect((await as(invited).read('/wallet/sources?view=balances')).available).toBe(String(3 * P));
    expect((await as(alice).read('/growth/invite')).invited_count).toBe(1);
    const refused = await failure(() => registerPlayer(client, 'erin', undefined, 'tenant-a', 'ffffffffffff'));
    expect(refused?.code).toBe('invalid_friend_code');
    expect((await as(alice).read('/growth/invite')).invited_count).toBe(1);
  }, 180_000);
  test('邀请页的一键领取：双方各按绑定时的规则领一次，重复领取不再入账', async () => {
    const invitee = await registerPlayer(client, 'frank', undefined, 'tenant-a', (await as(alice).read('/growth/invite')).code);
    const claim = (who: typeof alice) => as(who).write('/growth/invite/claim', 'POST', { all: true }, randomUUID());
    const timed = async (who: typeof alice) => Number((await as(who).read('/wallet/sources?view=balances')).timed_general_available);
    const pending = inviteView(await as(invitee).read('/growth/invite'));
    expect([pending.claimable_amount, pending.claimable_count, pending.registration_pending]).toEqual([String(4 * P), 1, String(4 * P)]);
    expect(inviteView(await as(alice).read('/growth/invite'))).toMatchObject({ claimable_amount: String(8 * P), registration_pending: '0' });
    const first = await claim(invitee);
    expect(first).toMatchObject({ claimed: true, awarded: 4 * P });
    expect(await timed(invitee)).toBe(4 * P);
    expect(await claim(invitee)).toMatchObject({ claimed: false, awarded: 0 });
    expect(await timed(invitee)).toBe(4 * P);
    const owner = await claim(alice);
    expect(owner.claimed).toBe(true);
    expect(await claim(alice)).toMatchObject({ claimed: false });
  }, 180_000);
});
describe('没有外部请求', () => {
  test('全程只有两个离线平台与本机被访问', () => {
    expect(client.refused).toEqual([]);
    expect(client.wx.badRequests + client.ali.badRequests).toBe(0);
  });
});
