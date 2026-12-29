// 1-6 举报（浏览器）：在作品详情页举报，Business 出现举报工单；决定"成立并下架"后 Client 下架作品，举报人在系统消息里看到处理结果。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { startClient } from '../integration/client-harness';
import { pageOrigin, startE2E } from './harness';
let e2e: Awaited<ReturnType<typeof startE2E>>;
const admin = (method: string, path: string, body?: unknown) => e2e.client.admin(method, path, body);
beforeAll(async () => {
  e2e = await startE2E('player_e2e_report', name => startClient(name, { business: true }));
  for (const [source, domain, actions] of [['report', 'report', ['none', 'hide', 'suspend', 'hide_suspend']], ['publication', 'review', ['publish']]] as const) {
    const created = await admin('POST', 'workflows', { tenant_id: 'tenant-a', source, domain, config: { name: source, reviewers: ['operator-root'], actions, reasons: ['复核'], checks: [] } });
    await admin('POST', 'workflows/' + created.id + '/publish', { revision: created.revision });
  }
}, 180_000);
afterAll(async () => { await e2e?.stop(); });
const decide = async (source: string, caseId: string, decision: Record<string, unknown>) => {
  const row = (await admin('GET', 'work-orders?limit=100&source=' + source)).items.find((item: any) => item.case_id === caseId);
  const current = await admin('GET', 'work-orders/' + row.id);
  return admin('POST', 'work-orders/' + current.id + '/decide', { revision: current.revision, ...decision });
};
test('举报作品，Business 决定成立并下架，举报人看到结果，作品不再可读', async () => {
  // 一部已发布的作品（作者为夹具账号，经 Business 工单审核通过）。
  const work = await e2e.client.fixture.call('POST', '/api/v1/works', { kind: 'character', name: '被举报的卡', content: { identity: '角色', opening: '开场。', introduction: '简介' } });
  const publication = await e2e.client.fixture.call('POST', '/api/v1/publications', { work_id: work.id, visibility: 'public' });
  expect((await decide('publication', publication.review_id, { conclusion: 'approved', age_rating: 'general' })).state).toBe('completed');
  const account = await e2e.createAccount('reporter');
  const { page } = await e2e.signedInPage(account);
  await page.getByRole('button', { name: '关闭公告' }).click({ timeout: 30_000 });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pageOrigin + '/webapp2/#cardDetail?tab=public&id=' + publication.id);
  await page.getByRole('heading', { name: '被举报的卡' }).first().waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '更多操作' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: '举报作品' }).click();
  await page.getByPlaceholder('请描述需要处理的内容').fill('内容涉嫌违规');
  const created = page.waitForResponse(response => response.url().endsWith('/api/v1/reports') && response.request().method() === 'POST', { timeout: 30_000 });
  await page.getByRole('button', { name: '提交举报' }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ target_type: 'publication', target_id: publication.id, reason: '内容涉嫌违规' });
  const report = await response.json() as { id: string; status: string };
  expect(report.status).toBe('open');
  await page.getByText('举报已提交，小芯会火速处理！').first().waitFor();
  // Business：举报工单，决定"成立并下架"。
  const waiting = (await admin('GET', 'work-orders?limit=100&source=report')).items.find((row: any) => row.case_id === report.id);
  expect(waiting).toMatchObject({ domain: 'report', state: 'assigned' });
  expect((await decide('report', report.id, { conclusion: 'upheld', action: 'hide', reason: '内容违规，作品已下架' })).state).toBe('completed');
  // 玩家端：系统消息里读到处理结果；作品不再出现在目录。
  await page.goto(pageOrigin + '/webapp2/#sysMessages');
  await page.reload();
  await page.getByText('内容违规，作品已下架').waitFor({ timeout: 30_000 });
  await page.goto(pageOrigin + '/webapp2/#discover');
  await page.reload();
  await page.waitForResponse(response => response.url().includes('/api/v1/catalog/works') && response.status() === 200, { timeout: 30_000 });
  expect(await page.getByText('被举报的卡').count()).toBe(0);
  expect(errors).toEqual([]);
}, 240_000);
