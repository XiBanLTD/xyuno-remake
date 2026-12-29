// 1-4 浏览与作品（浏览器）：在编辑器里创建角色卡，送审后 Business 出现待审工单；审核通过后另一个账号在发现页看到并打开它。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
beforeAll(async () => { e2e = await startE2E('player_e2e_browse'); }, 120_000);
afterAll(async () => { await e2e?.stop(); });
const failures = (page: Page) => {
  const seen: string[] = [];
  page.on('response', response => {
    const url = response.url();
    if (url.includes('/webapp2/api/v1/') && response.status() >= 400 && !url.endsWith('/auth/session')) seen.push(`${response.request().method()} ${url.replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')} → ${response.status()}`);
  });
  return seen;
};
/** 深链进入时直接用 store 里的角色 id（编辑页的 id 是草稿副本的 id，不是作品 id）。 */
const roleIds = (page: Page) => page.evaluate(async root => {
  const store: any = await import('/webapp2/@fs' + root + '/packages/web-shared/src/store.ts');
  return (store.app.data.roles as Array<{ id: string; name: string }>).map(role => role.id + '\t' + role.name);
}, process.cwd());
test('创建角色卡并送审，Business 出现待审工单，审核通过后读者在发现页看到', async () => {
  const author = await e2e.createAccount('author');
  const { page } = await e2e.signedInPage(author);
  const authorFailures = failures(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // 编辑器：展示信息、角色设定、故事设定（开场白）。
  await page.goto(pageOrigin + '/webapp2/#createSelect');
  await page.getByText('复杂创建').first().click();
  await page.locator('#work-display-name').fill('E2E钟表匠');
  await page.locator('textarea').first().fill('每晚十点，旧钟表店会为一位失约的客人留灯。');
  await page.getByRole('button', { name: '角色设定' }).click();
  await page.getByPlaceholder('填写角色在对白中使用的名字，例如「林舟」。').fill('陆时');
  await page.getByPlaceholder(/林舟是夜班值守员/).fill('三十四岁的钟表匠，话短、克制。');
  await page.getByRole('button', { name: '故事设定' }).click();
  await page.getByPlaceholder('给这条世界线取名，例如「末班车重逢」。').fill('雨夜');
  await page.getByPlaceholder(/停运三年的末班车/).fill('雨夜里，店门被推开。');
  await page.getByRole('button', { name: '开场白' }).click();
  await page.getByPlaceholder(/可以直接写：站台的灯亮了/).fill('雨水漫过台阶。陆时抬头：“这么晚了，还要修表吗？”');
  const created = page.waitForResponse(response => response.url().includes('/api/v1/works') && response.request().method() === 'POST', { timeout: 30_000 });
  await page.getByRole('button', { name: '提交', exact: true }).click();
  expect((await created).status()).toBe(200);
  await page.getByText('作品已保存到本地。').waitFor();
  // 作品详情：保存为公开并提交审核。
  const [roleId] = (await roleIds(page))[0].split('\t');
  await page.evaluate(id => { location.hash = '#cardDetail?id=' + id; }, roleId);
  await page.getByText('管理作品').first().click();
  await page.getByLabel('作品可见性').selectOption('public');
  const submitted = page.waitForResponse(response => response.url().includes('/api/v1/publications') && response.request().method() === 'POST', { timeout: 30_000 });
  await page.getByRole('button', { name: '提交审核' }).click();
  const publication = await (await submitted).json() as { id: string; review_id: string; review_status: string };
  expect(publication.review_status).toBe('pending');
  await page.getByText(/发布状态：审核中/).waitFor();
  // Business 工单。
  const queue = await e2e.client.fixture.call('GET', '/admin/v1/product/reviews', undefined, { actor: 'root', route: '/admin/v1/product/reviews' });
  const ticket = queue.items.find((row: { id: string }) => row.id === publication.review_id);
  expect(ticket).toMatchObject({ status: 'pending', requested_visibility: 'public' });
  expect(ticket.snapshot.name).toBe('E2E钟表匠');
  // 另一个账号：审核前不可见。
  const reader = await e2e.createAccount('reader');
  const { page: readerPage } = await e2e.signedInPage(reader);
  const readerFailures = failures(readerPage);
  await readerPage.goto(pageOrigin + '/webapp2/#discover');
  await readerPage.waitForResponse(response => response.url().includes('/api/v1/catalog/works') && response.status() === 200, { timeout: 30_000 });
  expect(await readerPage.getByText('E2E钟表匠').count()).toBe(0);
  // 审核通过后，发现页读到这张卡；发现页发出的目录请求用 v1 支持的排序。
  await e2e.client.fixture.call('POST', '/admin/v1/product/reviews/' + publication.review_id + '/decision', { status: 'approved', age_rating: 'general' }, { actor: 'root', route: '/admin/v1/product/reviews/:id/decision' });
  const catalogUrls: string[] = [];
  readerPage.on('request', request => { if (request.url().includes('/api/v1/catalog/works?')) catalogUrls.push(decodeURIComponent(request.url())); });
  await readerPage.reload();
  await readerPage.getByText('E2E钟表匠').first().waitFor({ timeout: 30_000 });
  expect(catalogUrls.length).toBeGreaterThan(0);
  expect(catalogUrls.every(url => /sort=(recommend|new)/.test(url) && !url.includes('seed=') && !url.includes('following='))).toBe(true);
  // 打开详情，评论区可读。
  await readerPage.evaluate(id => { location.hash = '#cardDetail?tab=public&id=' + id; }, publication.id);
  await readerPage.getByRole('heading', { name: 'E2E钟表匠' }).first().waitFor({ timeout: 30_000 });
  // 作者端读回发布状态。
  await page.goto(pageOrigin + '/webapp2/#myCharacters');
  await page.reload();
  await page.locator('.studio-work-card', { hasText: 'E2E钟表匠' }).locator('.studio-publication', { hasText: '已发布' }).waitFor({ timeout: 30_000 });
  expect(authorFailures).toEqual([]);
  expect(readerFailures).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
