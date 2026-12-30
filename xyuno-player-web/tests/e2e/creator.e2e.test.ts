// 批 5 创作者（浏览器，真实 v1 Client）：通过审核的创作者在「创作者中心」看到电池包与创作数据，已发布作品的「数据分析」入口可见并能打开；
// 没有分成规则时中心提示暂停，未通过审核的账号读不到中心。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
beforeAll(async () => { e2e = await startE2E('player_e2e_creator'); }, 180_000);
afterAll(async () => { await e2e?.stop(); });
const failed: string[] = [], errors: string[] = [];
const watch = (page: Page) => {
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url().includes('/webapp2/api/v1/') && response.status() >= 400 && !response.url().endsWith('/auth/session')) failed.push(`${response.request().method()} ${response.url().replace(pageOrigin, '')} ${response.status()}`);
  });
};
const write = (page: Page, path: string, body: unknown) => page.evaluate(async ([path, body]) => {
  const { csrf_token } = await (await fetch('/webapp2/api/v1/auth/session')).json();
  return (await fetch('/webapp2/api/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) })).json();
}, [path, body] as const);
test('创作者中心与作品数据分析：入口可见，数据只含计数与金额', async () => {
  const { client } = e2e;
  const account = await e2e.createAccount('creator');
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  watch(page);
  const application = await write(page, '/creator/applications', { statement: '长期创作角色卡' });
  await client.fixture.call('POST', '/admin/v1/product/creators/' + application.id + '/decision', { status: 'approved' }, { actor: 'root', route: '/admin/v1/product/creators/:id/decision' });
  const work = await write(page, '/works', { kind: 'character', name: '数据分析角色', content: { identity: '钟表匠', personality: '平和', opening: '雨夜，店门被推开。', introduction: '简介', tags: ['甜宠'], categories: ['原创'] } });
  const publication = await write(page, '/publications', { work_id: work.id, visibility: 'public' });
  await client.fixture.call('POST', '/admin/v1/product/reviews/' + publication.review_id + '/decision', { status: 'approved', age_rating: 'general' }, { actor: 'root', route: '/admin/v1/product/reviews/:id/decision' });
  // 创作者中心：电池包、分成说明、创作数据、作品排行与明细。
  await page.goto(pageOrigin + '/webapp2/#creatorApply');
  await page.reload();
  await page.getByRole('heading', { name: '创作者中心' }).first().waitFor({ timeout: 30_000 });
  await page.getByText('提取暂未开放').waitFor({ timeout: 30_000 });
  await page.getByRole('heading', { name: '创作数据' }).waitFor();
  await page.getByRole('heading', { name: '作品排行' }).waitFor();
  await page.getByText('今日分成已暂停。').waitFor({ state: 'attached' });
  await page.getByRole('button', { name: '30天' }).click();
  await page.getByText('所选期间暂无核销记录').waitFor({ timeout: 30_000 });
  await page.getByText('暂无入账记录').waitFor();
  // 我的创作里，已通过审核的作品有「数据分析」入口，进去是按日趋势。
  await page.goto(pageOrigin + '/webapp2/#myCharacters');
  await page.reload();
  await page.locator('summary[aria-label^="作品操作"]').first().click({ timeout: 30_000 });
  await page.getByRole('button', { name: '数据分析', exact: true }).click({ timeout: 30_000 });
  await page.waitForFunction(() => location.hash.startsWith('#workAnalysis'));
  await page.getByRole('heading', { name: '数据分析角色' }).waitFor({ timeout: 30_000 });
  await page.getByRole('navigation', { name: '统计周期' }).waitFor();
  await page.getByText('详情访问').first().waitFor();
  await page.getByRole('button', { name: '近 30 天' }).click();
  await page.getByText(/至 .* · 北京时间/).waitFor();
  // 响应里没有读者与会话。
  const analysis = await page.evaluate(async id => (await fetch('/webapp2/api/v1/creator/works/' + id + '/analysis?days=30')).json(), publication.id);
  expect(analysis.daily).toHaveLength(30);
  expect(JSON.stringify(analysis)).not.toContain(account.id);
  // 另一个没有通过审核的账号读不到中心。
  const other = await e2e.createAccount('creatorother');
  const { page: second } = await e2e.signedInPage(other);
  const refusal = await second.evaluate(async () => { const response = await fetch('/webapp2/api/v1/creator/center'); return [response.status, (await response.json()).error?.code]; });
  expect(refusal).toEqual([403, 'permission_denied']);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
