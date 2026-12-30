// 1-7 沙箱钱包（浏览器）：我的 → 钱包看余额，沙箱购买积分，积分明细与订单，兑换码，每日签到；全程不请求 v1 没有的 /wallet、/points 接口。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { startClient } from '../integration/client-harness';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
beforeAll(async () => {
  e2e = await startE2E('player_e2e_wallet', name => startClient(name, { business: true }));
  await e2e.client.admin('POST', 'catalog', { name: '电量包', kind: 'credits', price: 0, config: { credits: 20_000_000 } });
}, 180_000);
afterAll(async () => { await e2e?.stop(); });
const watch = (page: Page) => {
  const seen = { failed: [] as string[], requested: [] as string[], errors: [] as string[] };
  page.on('response', response => {
    const url = response.url();
    if (url.includes('/webapp2/api/v1/') && response.status() >= 400 && !url.endsWith('/auth/session')) seen.failed.push(`${response.request().method()} ${url.replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')} → ${response.status()}`);
  });
  // 个人页读一次 /wallet/sources 判断运营是否发布；未发布时其余的 /wallet、/points 接口不请求。
  page.on('request', request => { if (/\/api\/v1\/(wallet|points)\//.test(request.url()) && !/\/api\/v1\/wallet\/sources$/.test(request.url())) seen.requested.push(request.url()); });
  page.on('pageerror', error => seen.errors.push(error.message));
  return seen;
};
test('钱包：余额、沙箱购买、明细与订单、兑换码、签到', async () => {
  const account = await e2e.createAccount('wallet');
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  const seen = watch(page);
  await page.goto(pageOrigin + '/webapp2/#profile?tab=wallet');
  await page.getByText('积分余额').waitFor({ timeout: 30_000 });
  await page.getByText('可用积分').waitFor();
  expect(await page.locator('.wallet-amount strong').innerText()).toBe('0');
  // 沙箱购买：会员页的商品列表，原订单支付成功后余额更新。
  await page.getByRole('button', { name: '购买积分与会员' }).click();
  await page.getByRole('heading', { name: '电量包' }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '沙箱购买' }).first().click();
  await page.getByText('沙箱支付成功，权益已入账').waitFor({ timeout: 30_000 });
  // 积分明细与订单。
  await page.goto(pageOrigin + '/webapp2/#points');
  await page.reload();
  await page.getByText('沙箱充值').waitFor({ timeout: 30_000 });
  await page.getByText('已支付').first().waitFor();
  // 回到钱包看到账。
  await page.goto(pageOrigin + '/webapp2/#profile?tab=wallet');
  await page.reload();
  await page.locator('.wallet-amount strong').filter({ hasText: '20' }).waitFor({ timeout: 30_000 });
  // 活动页：签到与兑换码。
  await page.goto(pageOrigin + '/webapp2/#profile?tab=activity');
  await page.reload();
  await page.getByText('今日未签到').waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '签到领积分' }).click();
  await page.getByText('签到成功，获得 1 积分。').waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '今日已签到' }).waitFor();
  const cdk = await e2e.client.admin('POST', 'cdk', { amount: 3_000_000, max_uses: 1 });
  await page.getByLabel('兑换码').fill(cdk.code);
  await page.getByRole('button', { name: '兑换', exact: true }).click();
  await page.getByText(/兑换成功 · 3 积分/).waitFor({ timeout: 30_000 });
  await page.goto(pageOrigin + '/webapp2/#profile?tab=wallet');
  await page.reload();
  await page.locator('.wallet-amount strong').filter({ hasText: '24' }).waitFor({ timeout: 30_000 });
  // 邀请入口在批 3 开放：活动页给出去邀请好友的入口（邀请页本身见 payments.e2e）。
  await page.goto(pageOrigin + '/webapp2/#profile?tab=activity');
  await page.reload();
  await page.getByText('今日已签到').first().waitFor({ timeout: 30_000 });
  expect(await page.getByText('邀请好友').count()).toBe(1);
  expect(seen.requested).toEqual([]);
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
}, 240_000);
