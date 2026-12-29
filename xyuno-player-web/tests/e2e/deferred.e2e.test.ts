// 1-8 未开放入口（浏览器）：深链进入每个未开放页面都显示同一个"暂未开放"空态，且不向 v1 没有的接口发请求；个人页的入口也不露出。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { v1DeferredPages } from '../../apps/player-web/src/services/v1-availability';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
beforeAll(async () => { e2e = await startE2E('player_e2e_deferred'); }, 120_000);
afterAll(async () => { await e2e?.stop(); });
const labels: Record<string, string> = {
  workAnalysis: '作品数据分析', charging: '充电中心', chargingOrders: '充电记录', inviteReward: '邀请奖励',
  // V4 本来就列为 v2 的页面。
  withdrawal: '提现', dressingStore: '装扮商城', moments: '动态', msgAdd: '添加好友', socialChat: '真人会话', youthMode: '青少年模式',
};
/** v1 没有对应接口的路径：任何页面都不应请求。 */
const missing = /\/api\/v1\/(points\/(packs|memberships|orders|membership-orders|apple-receipts|order-history|first-recharge-record)|growth\/checkin\/makeup|commerce\/(notices|checkins\/makeup)|creator\/(center|works\/[^/]+\/analysis)|badges|support\/(assistant|attachments)|card\/import|social\/events\/read-items)(\/|\?|$)/;
test('深链进入未开放页面：统一的"暂未开放"，不发 v1 没有的请求', async () => {
  const account = await e2e.createAccount('deferred');
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  const errors: string[] = [], forbidden: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (missing.test(request.url())) forbidden.push(request.method() + ' ' + request.url().replace(pageOrigin, '')); });
  for (const page_ of v1DeferredPages) expect(Object.keys(labels)).toContain(page_);
  for (const [route, label] of Object.entries(labels)) {
    await page.goto(pageOrigin + '/webapp2/#' + route + (route === 'workAnalysis' ? '?id=publication-x' : ''));
    const empty = page.getByTestId('unavailable-route');
    await empty.getByRole('heading', { name: label, exact: true }).waitFor({ timeout: 30_000 });
    expect([route, await empty.getByText('暂未开放').count()]).toEqual([route, 1]);
    await empty.getByRole('button', { name: '返回首页' }).waitFor();
  }
  // 个人页：钱包与活动页只有 v1 的沙箱入口，没有邀请、徽章。
  for (const tab of ['wallet', 'activity']) {
    await page.goto(pageOrigin + '/webapp2/#profile?tab=' + tab);
    await page.getByRole('navigation', { name: '我的分段' }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
    expect(await page.getByText('邀请好友').count()).toBe(0);
  }
  await page.goto(pageOrigin + '/webapp2/#editProfile');
  await page.waitForTimeout(800);
  expect(await page.getByText('装配标签').count()).toBe(0);
  expect(forbidden).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
