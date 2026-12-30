// 1-6 客服（浏览器）：在页面里提交带截图的反馈，Business 出现客服工单，运营回复与决定后玩家端的工单页读到。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { startClient } from '../integration/client-harness';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
beforeAll(async () => {
  e2e = await startE2E('player_e2e_support', name => startClient(name, { business: true }));
  const created = await e2e.client.admin('POST', 'workflows', { tenant_id: 'tenant-a', source: 'support', domain: 'support', config: { name: 'support', reviewers: ['operator-root'], actions: ['resolve'], reasons: ['复核'], checks: [] } });
  await e2e.client.admin('POST', 'workflows/' + created.id + '/publish', { revision: created.revision });
}, 180_000);
afterAll(async () => { await e2e?.stop(); });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==', 'base64');
const failures = (page: Page) => {
  const seen: string[] = [];
  page.on('response', response => {
    const url = response.url();
    if (url.includes('/webapp2/api/v1/') && response.status() >= 400 && !url.endsWith('/auth/session')) seen.push(`${response.request().method()} ${url.replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')} → ${response.status()}`);
  });
  return seen;
};
test('提交带截图的反馈，运营回复并决定后，玩家在我的工单里读到', async () => {
  const account = await e2e.createAccount('support');
  const { page } = await e2e.signedInPage(account);
  // 登录后落在发现页，首次进入会弹出欢迎公告。
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  const seen = failures(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') requests.push(request.method() + ' ' + request.url().replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')); });
  await page.goto(pageOrigin + '/webapp2/#personal');
  await page.locator('.feedback-float-button').waitFor({ timeout: 30_000 });
  await page.locator('.feedback-float-button').click();
  await page.getByPlaceholder('例如：打开会话后内容为空').fill('发现页打不开');
  await page.getByPlaceholder('请描述复现步骤和看到的现象').fill('点进发现页以后一直转圈。');
  await page.locator('.feedback-float-attachment input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await page.locator('.feedback-float-attachment img[alt="待上传截图"]').waitFor();
  const created = page.waitForResponse(response => response.url().endsWith('/api/v1/support/tickets') && response.request().method() === 'POST', { timeout: 60_000 });
  await page.getByRole('button', { name: '提交反馈' }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  const ticket = await response.json() as { id: string };
  await page.getByText('已提交').first().waitFor();
  // 上传走通用的 /assets；/support/attachments 只用于按消息读取（GET），不用于上传。
  expect(requests.some(line => line.includes('/support/attachments'))).toBe(false);
  expect(requests.some(line => line.startsWith('POST') && line.endsWith('/api/v1/assets'))).toBe(true);
  // Business：客服工单、附件。
  const detail = await e2e.client.admin('GET', 'tickets/' + ticket.id);
  expect(detail.subject).toBe('发现页打不开');
  expect(detail.messages[0].text).toContain('点进发现页以后一直转圈。');
  expect(detail.messages[0].attachments.length).toBeGreaterThanOrEqual(1);
  expect(detail.messages[0].attachments.every((id: string) => id.startsWith('asset_'))).toBe(true);
  // 运营回复、决定。
  await e2e.client.admin('POST', 'tickets/' + ticket.id + '/messages', { text: '已收到，正在核实。' });
  const order = (await e2e.client.admin('GET', 'work-orders?limit=50&source=support')).items.find((row: any) => row.case_id === ticket.id);
  const current = await e2e.client.admin('GET', 'work-orders/' + order.id);
  expect((await e2e.client.admin('POST', 'work-orders/' + current.id + '/decide', { revision: current.revision, conclusion: 'approved', reason: '问题已处理' })).state).toBe('completed');
  // 玩家端：我的工单里读到回复与结论，附件可加载。
  await page.goto(pageOrigin + '/webapp2/#supportTickets?id=' + ticket.id);
  await page.reload();
  await page.getByText('已收到，正在核实。').waitFor({ timeout: 30_000 });
  await page.getByText('审核通过：问题已处理').waitFor();
  const attachment = page.waitForResponse(item => item.url().includes('/api/v1/support/attachments/') && item.url().includes('message_id='), { timeout: 30_000 });
  await page.getByRole('button', { name: '加载附件' }).first().click();
  expect([(await attachment).status(), (await attachment).headers()['content-type']]).toEqual([200, 'image/webp']);
  await page.locator('img.support-chat-attachment').first().waitFor({ timeout: 30_000 });
  expect(seen).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
test('在线客服页没有小助手：提示整理为工单，不请求 /support/assistant', async () => {
  const account = await e2e.createAccount('human');
  const { page } = await e2e.signedInPage(account);
  const assistant: string[] = [];
  page.on('request', request => { if (request.url().includes('/support/assistant')) assistant.push(request.url()); });
  await page.goto(pageOrigin + '/webapp2/#supportChat');
  await page.getByRole('heading', { name: '客服与反馈' }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '我要反馈一个问题' }).click();
  await page.getByText('描述这个问题').waitFor();
  // 聊天里添加图片：走通用上传 POST /assets，缩略图用 /assets/:id/content 读取。
  const uploaded = page.waitForResponse(response => response.url().endsWith('/api/v1/assets') && response.request().method() === 'POST', { timeout: 30_000 });
  await page.locator('input.support-chat-file').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png });
  const asset = await (await uploaded).json() as { id: string };
  await page.locator('.support-chat-thumbnails img').first().waitFor({ timeout: 30_000 });
  await page.getByLabel('描述问题').fill('登录后头像不显示');
  await page.getByLabel('描述问题').press('Enter');
  await page.getByRole('button', { name: '整理为工单' }).click();
  const created = page.waitForResponse(response => response.url().endsWith('/api/v1/support/tickets') && response.request().method() === 'POST', { timeout: 30_000 });
  await page.getByRole('button', { name: '确认提交' }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ subject: '登录后头像不显示', text: expect.stringContaining('登录后头像不显示'), attachments: [asset.id] });
  expect(assistant).toEqual([]);
}, 240_000);
