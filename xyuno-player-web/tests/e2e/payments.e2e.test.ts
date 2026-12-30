// 批 3 充电中心与订单页（浏览器，真实 v1 Client，商户已开放，微信与支付宝由离线平台桩应答）：
// 选档 → 立即充电 → 微信扫码（付款码、轮询、我已支付）→ 到账与回执 → 充电记录；渠道不可达时提示"原付款待核对"并保留原单；
// 支付宝电脑网页的付款码（页面请求被拦截，不出网）；月卡开通与开通赠电；邀请奖励页与注册页的好友码。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { pageOrigin, startE2E } from './harness';
import { offer, P, startPaymentClient } from '../integration/payment-harness';
let e2e: Awaited<ReturnType<typeof startE2E<Awaited<ReturnType<typeof startPaymentClient>>>>>;
beforeAll(async () => {
  e2e = await startE2E('player_e2e_payments', name => startPaymentClient(name));
  await e2e.client.offers([
    offer('pack6'), offer('plain', { name: '10电量', amount_minor: 1000, base_points: 10, first_bonus_points: 0, regular_bonus_points: 0 }),
    offer('vip', { kind: 'membership', name: '月卡', amount_minor: 3000, base_points: 0, first_bonus_points: 0, regular_bonus_points: 0, days: 30 }),
  ]);
  await e2e.client.admin('POST', 'benefits', { expected_revision: 0, daily_plan: true, opening: 0, daily: 20, free_rounds: 20, tiers: [{ id: 'vip', name: '月卡', opening: 5, daily: 10, unlimited: true }] });
}, 180_000);
afterAll(async () => { await e2e?.stop(); });
const failed: string[] = [], errors: string[] = [], outside: string[] = [];
const watch = async (page: Page) => {
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.url().includes('/webapp2/api/v1/') && response.status() >= 400 && !response.url().endsWith('/auth/session')) failed.push(`${response.request().method()} ${response.url().replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')} → ${response.status()}`); });
  // 支付宝页面的付款码在 iframe 里加载：拦截并回一个空页面，任何其他外部请求都记下来。
  await page.route(url => !url.href.startsWith(pageOrigin) && !url.href.startsWith('data:') && !url.href.startsWith('blob:'), route => {
    const url = route.request().url();
    if (url.startsWith('https://openapi.alipay.com/')) return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>offline alipay page</p>' });
    outside.push(url);
    return route.abort();
  });
};
const read = (page: Page, path: string) => page.evaluate(async path => (await fetch('/webapp2/api/v1' + path)).json(), path);
const orders = async (page: Page) => (await read(page, '/points/orders?limit=20')).items as any[];
/** 失败时把当时的页面存到临时目录，便于核对（不进仓库）。 */
let shown: Page | undefined;
const pageTest = (name: string, run: () => Promise<void>, timeout: number) => test(name, async () => {
  try { await run(); }
  catch (error) {
    if (shown) { await shown.screenshot({ path: '/tmp/payments-e2e.png', fullPage: true }).catch(() => {}); writeFileSync('/tmp/payments-e2e.html', await shown.content().catch(() => '')); }
    throw error;
  }
}, timeout);
async function open(label: string) {
  const account = await e2e.createAccount(label);
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  await watch(page);
  shown = page;
  return { account, page };
}
/** 渠道向商户回调，然后让页面看到结果。 */
const wechatPaid = async (id: string) => {
  const number = id.slice(6);
  e2e.client.wx.pay(number);
  expect((await e2e.client.wechatNotify(e2e.client.wx.notification(e2e.client.wx.successNotice(number)))).status).toBe(204);
};
pageTest('微信：选档、立即充电、扫码、渠道不可达时保留原单、到账后看到回执与充电记录', async () => {
  const { page } = await open('wechat');
  await page.goto(pageOrigin + '/webapp2/#charging');
  // 首充档单列，复充档在网格里。
  await page.getByRole('heading', { name: '选择档位' }).waitFor({ timeout: 30_000 });
  await page.getByText('首充专享').first().waitFor();
  await page.getByRole('button', { name: /首充专享/ }).click();
  await page.getByRole('button', { name: '立即充电' }).click();
  // 订单摘要：两个渠道按钮（电脑页），选微信。
  await page.getByRole('heading', { name: '您的订单' }).waitFor();
  await page.getByRole('button', { name: /微信支付/ }).click();
  await page.getByRole('heading', { name: '扫码确认' }).waitFor({ timeout: 30_000 });
  await page.getByRole('img', { name: '本笔微信订单付款码' }).waitFor({ timeout: 30_000 });
  const [order] = await orders(page);
  expect(order).toMatchObject({ status: 'awaiting_payment', channel: 'wechat', sku: 'pack6' });
  expect(e2e.client.wx.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  // 还没付款就点"我已支付"：仍是待支付，原单与付款码保留。
  await page.getByRole('button', { name: '我已支付，查到账' }).click();
  await page.getByRole('img', { name: '本笔微信订单付款码' }).waitFor();
  expect((await orders(page))[0]).toMatchObject({ order_id: order.order_id, status: 'awaiting_payment' });
  // 渠道不可达时再点：结果未知，付款码与原单保留、仍是待支付，不认定成功也不换单。
  await e2e.client.fixture.db.query("UPDATE payment_attempts SET checked_at=checked_at-interval '10 seconds' WHERE order_id=$1", [order.order_id]);
  e2e.client.wx.pay(order.order_id.slice(6));
  e2e.client.wx.fault = 'down';
  await page.getByRole('button', { name: '我已支付，查到账' }).click();
  await page.getByText('待支付', { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByRole('img', { name: '本笔微信订单付款码' }).waitFor();
  expect((await e2e.client.fixture.db.query('SELECT failures FROM payment_attempts WHERE order_id=$1', [order.order_id])).rows[0].failures).toBeGreaterThan(0);
  expect((await orders(page)).map(row => [row.order_id, row.status, row.payment_review_pending])).toEqual([[order.order_id, 'awaiting_payment', false]]);
  expect((await read(page, '/wallet/sources?view=balances')).available).toBe('0');
  // 渠道恢复后按原号查询：到账，回执是支付成功与到账 8 电量。
  e2e.client.wx.fault = undefined;
  await e2e.client.fixture.db.query("UPDATE payment_attempts SET due_at=clock_timestamp()-interval '1 second',checked_at=checked_at-interval '10 seconds' WHERE order_id=$1", [order.order_id]);
  await page.getByRole('button', { name: '我已支付，查到账' }).click();
  await page.getByRole('heading', { name: '支付成功' }).waitFor({ timeout: 30_000 });
  await page.getByText('+8').waitFor();
  expect((await orders(page)).map(row => [row.order_id, row.status])).toEqual([[order.order_id, 'paid']]);
  await page.getByRole('button', { name: '查看充值记录' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#chargingOrders'));
  await page.getByText('已到账').first().waitFor({ timeout: 30_000 });
  await page.getByText(/¥6 档/).first().waitFor();
  await page.getByText(/微信支付/).first().waitFor();
  expect((await read(page, '/wallet/sources?view=balances')).available).toBe(String(8 * P));
  // 首充已用：再进充电中心，首充档变为"首充资格已使用"，不再提供首充下单。
  await page.goto(pageOrigin + '/webapp2/#charging');
  await page.getByText('首充资格已使用').first().waitFor({ timeout: 30_000 });
  expect((await orders(page))).toHaveLength(1);
}, 240_000);
pageTest('支付宝：电脑网页的付款码来自校验通过的签名地址，到账后订单页显示已到账', async () => {
  const { page } = await open('alipay');
  await page.goto(pageOrigin + '/webapp2/#charging');
  await page.getByRole('heading', { name: '选择档位' }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: /10 电量/ }).first().click();
  await page.getByRole('button', { name: '立即充电' }).click();
  await page.getByRole('button', { name: /支付宝/ }).click();
  await page.getByRole('heading', { name: '扫码确认' }).waitFor({ timeout: 30_000 });
  await page.locator('iframe.alipay-page').waitFor();
  expect(await page.locator('iframe.alipay-page').getAttribute('src')).toMatch(/^https:\/\/openapi\.alipay\.com\/gateway\.do\?/);
  const [order] = await orders(page);
  expect(order).toMatchObject({ channel: 'alipay', status: 'awaiting_payment', amount_minor: 1000 });
  const number = order.order_id.slice(6);
  e2e.client.ali.trades.set(number, { state: 'WAIT_BUYER_PAY', total: 1000 });
  e2e.client.ali.pay(number);
  expect(await (await e2e.client.alipayNotify(e2e.client.ali.notification(number))).text()).toBe('success');
  await page.getByRole('button', { name: '我已支付，查到账' }).click();
  await page.getByRole('heading', { name: '支付成功' }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '查看充值记录' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#chargingOrders'));
  await page.getByText('已到账').first().waitFor({ timeout: 30_000 });
  await page.getByText(/支付宝/).first().waitFor();
}, 240_000);
pageTest('月卡：选档位、开通、扫码付款后会员生效，开通赠电只到账一次', async () => {
  const { page } = await open('member');
  await page.goto(pageOrigin + '/webapp2/#charging?tab=membership');
  await page.getByRole('button', { name: '月卡', exact: true }).first().waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: /月卡.*¥30\.00/ }).first().click();
  await page.getByRole('button', { name: '立即购买' }).click();
  await page.getByRole('heading', { name: '确认购买月卡' }).waitFor();
  await page.getByRole('button', { name: '微信支付' }).click();
  await page.getByRole('img', { name: '本笔微信订单付款码' }).waitFor({ timeout: 30_000 });
  const [order] = (await read(page, '/points/membership-orders?limit=20')).items;
  expect(order).toMatchObject({ kind: 'membership', status: 'awaiting_payment', membership_duration_days: 30 });
  await wechatPaid(order.order_id);
  await page.getByRole('button', { name: '我已支付，查到账' }).click();
  await page.getByRole('heading', { name: '月卡支付成功' }).waitFor({ timeout: 30_000 });
  const paid = await read(page, '/points/orders/' + order.order_id);
  expect(paid).toMatchObject({ status: 'paid', membership_rewards: { opening_points: 5 } });
  expect((await read(page, '/wallet/sources?view=balances')).available).toBe(String(5 * P));
  expect((await read(page, '/points/memberships?client=h5')).current_sku).toBe('vip');
}, 240_000);
pageTest('邀请：注册页带着好友码，邀请奖励页读到邀请码与可领取的奖励，一键领取只入账一次', async () => {
  await e2e.client.admin('POST', 'invite-policy', { tenant_id: 'tenant-a', bind_reward: 4 * P, conversation_reward: 0, enabled: true });
  const { page: inviter } = await open('inviter');
  await inviter.goto(pageOrigin + '/webapp2/#inviteReward');
  await inviter.getByRole('heading', { name: '我的好友邀请码' }).waitFor({ timeout: 30_000 });
  await inviter.waitForFunction(() => /^[0-9a-f]{12}$/.test(document.querySelector('.product-card code')?.textContent?.trim() ?? ''), undefined, { timeout: 30_000 });
  const code = (await inviter.locator('.product-card code').first().textContent())!.trim();
  expect(code).toMatch(/^[0-9a-f]{12}$/);
  // 注册页：邀请链接带来的好友码预填在选填栏里。
  const page = await (await e2e.browser.newContext()).newPage();
  await watch(page);
  await page.goto(pageOrigin + '/webapp2/#register?id=friend-' + code);
  await page.getByLabel('好友邀请码（选填）').waitFor({ timeout: 30_000 });
  expect(await page.getByLabel('好友邀请码（选填）').inputValue()).toBe(code);
  // 被邀请的账号（经同一接口注册并绑定）领取注册奖励；邀请人的页面读到一笔待领取。
  const invited = await fetch(e2e.client.fixture.base + '/api/v1/auth/email-code', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: pageOrigin }, body: JSON.stringify({ email: 'guest' + Date.now() + '@qq.com' }) });
  expect(invited.status).toBe(200);
  const mail = e2e.client.mails.at(-1)!;
  const registered = await fetch(e2e.client.fixture.base + '/api/v1/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: pageOrigin },
    body: JSON.stringify({ email: mail.email, password: 'Player-Web-Password-1', code: mail.code, xiaohongshu_id: '9' + String(Date.now()).slice(-9), friend_code: code,
      consent: { terms: true, privacy: true, adult: true, version: e2e.client.emailAuth.legalVersion } }) });
  expect(registered.status).toBe(200);
  await inviter.reload();
  await inviter.getByText(/已邀请 1 人/).waitFor({ timeout: 30_000 });
  await inviter.getByRole('button', { name: '一键领取' }).click();
  await inviter.getByText(/已领取 4 限时通用电量/).waitFor({ timeout: 30_000 });
  expect(Number((await read(inviter, '/wallet/sources?view=balances')).timed_general_available)).toBe(4 * P);
  await inviter.waitForFunction(() => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('一键领取'))?.disabled === true, undefined, { timeout: 30_000 });
}, 240_000);
test('没有任何请求离开本机，页面没有脚本错误与失败请求', () => {
  expect(outside).toEqual([]);
  expect(e2e.client.refused).toEqual([]);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
});
