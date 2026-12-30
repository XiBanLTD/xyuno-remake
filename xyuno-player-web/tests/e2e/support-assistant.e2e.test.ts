// C6 客服小助手（浏览器）：提问后任务只登记一次、模型只调一次，回复经护栏检测后显示；护栏拒绝的回复不显示。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { pageOrigin, startE2E } from './harness';
import { startChatClient } from '../integration/chat-harness';
let e2e: Awaited<ReturnType<typeof startE2E<Awaited<ReturnType<typeof startChatClient>>>>>;
beforeAll(async () => { e2e = await startE2E('player_e2e_assistant', startChatClient); }, 120_000);
afterAll(async () => { await e2e?.stop(); });
const supportCalls = () => e2e.client.provider.calls.filter(call => JSON.stringify(call.body).includes('客服对话记录'));
test('提问得到回复：POST 一次，同一个键读回任务，模型一次，输入输出都经检测', async () => {
  const account = await e2e.createAccount('assistant');
  const { page } = await e2e.signedInPage(account);
  const posts: string[] = [], reads: string[] = [], failures: string[] = [], errors: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/v1/support/assistant') && request.method() === 'POST') posts.push(request.headers()['idempotency-key']);
    if (request.url().includes('/api/v1/requests/')) reads.push(request.url().split('/').pop()!);
  });
  page.on('response', response => { if (response.url().includes('/webapp2/api/v1/') && response.status() >= 400 && !response.url().endsWith('/auth/session')) failures.push(response.status() + ' ' + response.url()); });
  page.on('pageerror', error => errors.push(error.message));
  e2e.client.provider.reply = () => '先在创作页保存角色，再提交审核。';
  const checksBefore = e2e.client.checks.length;
  await page.goto(pageOrigin + '/webapp2/#supportChat');
  await page.getByRole('heading', { name: '小助手' }).waitFor({ timeout: 30_000 });
  await page.getByLabel('问小助手').fill('怎么发布作品');
  await page.getByLabel('问小助手').press('Enter');
  await page.getByText('先在创作页保存角色，再提交审核。').waitFor({ timeout: 60_000 });
  expect(posts).toHaveLength(1);
  expect(reads.every(key => key === posts[0])).toBe(true);
  expect(supportCalls()).toHaveLength(1);
  expect(JSON.stringify(supportCalls()[0].body.messages.at(-1).content)).toContain('怎么发布作品');
  const directions = e2e.client.operations(checksBefore).map(item => item.direction + ':' + item.input_attribution).sort();
  expect(directions.filter(item => item.startsWith('input'))).toEqual(['input:current_user', 'input:mixed_context']);
  expect(directions.filter(item => item.startsWith('output')).length).toBeGreaterThanOrEqual(1);
  expect(failures).toEqual([]);
  expect(errors).toEqual([]);
}, 240_000);
test('被护栏拒绝的回复不进入页面', async () => {
  const account = await e2e.createAccount('assistant-denied');
  const { page } = await e2e.signedInPage(account);
  e2e.client.provider.reply = () => '不该出现的违规回复';
  e2e.client.rejected.add('不该出现的违规回复');
  await page.goto(pageOrigin + '/webapp2/#supportChat');
  await page.getByLabel('问小助手').fill('另一个问题');
  await page.getByLabel('问小助手').press('Enter');
  await page.getByText('内容安全检查未通过').first().waitFor({ timeout: 60_000 });
  expect(await page.content()).not.toContain('不该出现的违规回复');
}, 240_000);
