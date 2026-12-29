// 1-9 决定已保存但 Client 未执行（浏览器）：作者的"我的创作"在对账前仍显示审核中，对账执行后才显示已发布。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { startClient } from '../integration/client-harness';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
beforeAll(async () => {
  e2e = await startE2E('player_e2e_unknown', name => startClient(name, { business: true }));
  const created = await e2e.client.admin('POST', 'workflows', { tenant_id: 'tenant-a', source: 'publication', domain: 'review', config: { name: 'publication', reviewers: ['operator-root'], actions: ['publish'], reasons: ['复核'], checks: [] } });
  await e2e.client.admin('POST', 'workflows/' + created.id + '/publish', { revision: created.revision });
}, 180_000);
afterAll(async () => { await e2e?.stop(); });
const csrfFetch = (page: Page, path: string, body: unknown) => page.evaluate(async ([path, body]) => {
  const { csrf_token } = await (await fetch('/webapp2/api/v1/auth/session')).json();
  const response = await fetch('/webapp2/api/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
  return response.json();
}, [path, body] as const);
test('审核决定丢失：对账前显示审核中，对账执行后显示已发布', async () => {
  const account = await e2e.createAccount('unknown');
  const { page } = await e2e.signedInPage(account);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const work = await csrfFetch(page, '/works', { kind: 'character', name: 'E2E对账卡', content: { identity: '钟表匠', opening: '雨夜。', introduction: '简介' } });
  const publication = await csrfFetch(page, '/publications', { work_id: work.id, visibility: 'public' });
  expect(publication.review_status).toBe('pending');
  const { admin, commands } = e2e.client;
  const row = (await admin('GET', 'work-orders?limit=50&source=publication')).items.find((item: any) => item.case_id === publication.review_id);
  const current = await admin('GET', 'work-orders/' + row.id);
  commands!.loseNext();
  expect((await admin('POST', 'work-orders/' + current.id + '/decide', { revision: current.revision, conclusion: 'approved', age_rating: 'general' })).state).toBe('unknown');
  const card = () => page.locator('.studio-work-card', { hasText: 'E2E对账卡' });
  await page.goto(pageOrigin + '/webapp2/#myCharacters');
  await page.reload();
  // 默认的"已发布"筛选里没有这张卡；在"审核中"筛选里，卡片的发布状态是审核中。
  await page.locator('.chip--filter', { hasText: '已发布' }).first().click();
  expect(await card().count()).toBe(0);
  await page.locator('.chip--filter', { hasText: '审核中' }).click();
  await card().locator('.studio-publication', { hasText: '审核中' }).waitFor({ timeout: 30_000 });
  const fresh = await admin('GET', 'work-orders/' + current.id);
  expect((await admin('POST', 'work-orders/' + current.id + '/reconcile', { revision: fresh.revision })).state).toBe('completed');
  await page.reload();
  await card().locator('.studio-publication', { hasText: '已发布' }).waitFor({ timeout: 30_000 });
  expect(errors).toEqual([]);
}, 240_000);
