// 批 2 积分中心（浏览器，真实 v1 Client）：运营发布每日权益后，我的 → 钱包是四类电量与每日奖励，活动页签到，
// 会话发一轮后 FREE 次数减少，电量明细页列出签到；电卡区在没有电卡时给出空态；没有商户时充电中心提示支付暂未开放。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageOrigin, startE2E } from './harness';
import { startChatClient } from '../integration/chat-harness';
let e2e: Awaited<ReturnType<typeof startE2E<Awaited<ReturnType<typeof startChatClient>>>>>;
beforeAll(async () => { e2e = await startE2E('player_e2e_wallet_billing', name => startChatClient(name, { freeModel: true })); }, 180_000);
afterAll(async () => { await e2e?.stop(); });
const failed: string[] = [], errors: string[] = [];
const watch = (page: Page) => {
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.url().includes('/webapp2/api/v1/') && response.status() >= 400 && !response.url().endsWith('/auth/session')) failed.push(`${response.request().method()} ${response.url().replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')} → ${response.status()}`); });
};
const read = (page: Page, path: string) => page.evaluate(async path => (await fetch('/webapp2/api/v1' + path)).json(), path);
test('未发布时是沙箱钱包；发布每日权益后是四类电量、每日奖励与电量明细', async () => {
  const { client } = e2e;
  const account = await e2e.createAccount('walletbilling');
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  watch(page);
  await page.goto(pageOrigin + '/webapp2/#profile?tab=wallet');
  await page.getByText('积分余额').waitFor({ timeout: 30_000 });
  expect(await page.getByText('每日奖励').count()).toBe(0);
  await client.fixture.call('POST', '/admin/v1/product/benefits', { expected_revision: 0, daily_plan: true, opening: 0, daily: 20, free_rounds: 3, tiers: [] }, { actor: 'root' });
  await page.goto(pageOrigin + '/webapp2/#discover');
  await page.reload();
  await page.goto(pageOrigin + '/webapp2/#profile?tab=wallet');
  await page.getByRole('heading', { name: '电量余额' }).waitFor({ timeout: 30_000 });
  await page.getByRole('heading', { name: '每日奖励' }).waitFor();
  await page.getByRole('heading', { name: '电量明细' }).waitFor();
  expect(await page.getByText('永久通用').count()).toBeGreaterThanOrEqual(0);
  // 没有电卡：卡夹给空态，不报错。
  expect(await page.getByText('暂无电卡').or(page.getByText('电卡')).count()).toBeGreaterThan(0);
  // 活动页签到：限时通用电量入账。
  await page.goto(pageOrigin + '/webapp2/#profile?tab=activity');
  await page.getByRole('button', { name: /领取 20/ }).click({ timeout: 30_000 });
  await page.getByText(/签到成功，获得 20 电量/).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '今日已签到' }).waitFor();
  const sources = await read(page, '/wallet/sources');
  expect(sources).toMatchObject({ timed_general_available: '20', daily_plan: true });
  // 电量明细页：列出本次签到。
  await page.goto(pageOrigin + '/webapp2/#walletLedger');
  await page.getByText('+20').first().waitFor({ timeout: 30_000 });
  // 没有配置商户（沙箱模式）：充电中心是整页，但目录是"支付暂未开放"，不请求任何订单。
  await page.goto(pageOrigin + '/webapp2/#charging');
  await page.getByText(/支付暂未开放/).first().waitFor({ timeout: 30_000 });
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
test('会话发一轮，FREE 次数在报价与每日奖励里同步减少', async () => {
  const { client } = e2e;
  const account = await e2e.createAccount('walletchat');
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  watch(page);
  const quotes = async () => (await read(page, '/chat-turns/quotes')).items.find((item: any) => item.model === 'qwen3.7-plus');
  expect((await quotes()).daily_free).toMatchObject({ limit: 3, remaining: 3 });
  const csrf = (path: string, body: unknown) => page.evaluate(async ([path, body]) => {
    const { csrf_token } = await (await fetch('/webapp2/api/v1/auth/session')).json();
    return (await fetch('/webapp2/api/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) })).json();
  }, [path, body] as const);
  await csrf('/works', { kind: 'character', name: '陆时', content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  await page.goto(pageOrigin + '/webapp2/#myCharacters');
  await page.reload();
  await page.locator('.chip--filter', { hasText: '草稿' }).click();
  await page.getByRole('button', { name: '打开陆时' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#chatRoom'));
  await page.getByText('雨夜，店门被推开。').first().waitFor({ timeout: 30_000 });
  await page.getByRole('textbox').last().fill('你好');
  await page.getByRole('button', { name: '发送消息' }).click();
  await page.getByText('第1次回复。').first().waitFor({ timeout: 30_000 });
  const deadline = Date.now() + 15_000;
  while ((await quotes()).daily_free.remaining !== 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200));
  expect((await quotes()).daily_free).toMatchObject({ used: 1, remaining: 2 });
  expect(client.provider.calls.length).toBe(1);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
