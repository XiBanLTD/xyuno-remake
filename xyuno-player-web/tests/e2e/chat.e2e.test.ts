// 1-5 会话与消息（浏览器）：开会话、发消息走任务与缓冲交付，回复在 task.done 之前不进入浏览器；
// 提交后断网、恢复并刷新页面，按原请求取回结果，上游只收到一次请求；护栏每轮三次检测。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageOrigin, startE2E } from './harness';
import { startChatClient } from '../integration/chat-harness';
let e2e: Awaited<ReturnType<typeof startE2E<Awaited<ReturnType<typeof startChatClient>>>>>;
beforeAll(async () => { e2e = await startE2E('player_e2e_chat', startChatClient); }, 120_000);
afterAll(async () => { await e2e?.stop(); });
const csrfFetch = (page: Page, path: string, body: unknown) => page.evaluate(async ([path, body]) => {
  const { csrf_token } = await (await fetch('/webapp2/api/v1/auth/session')).json();
  const response = await fetch('/webapp2/api/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
  return response.json();
}, [path, body] as const);
/** 记录浏览器收到的一切：HTTP 响应正文与 WebSocket 帧，按先后编号。 */
function recorder(page: Page) {
  const events: Array<{ n: number; kind: 'http' | 'ws'; label: string; body: string }> = [];
  page.on('websocket', ws => ws.on('framereceived', frame => events.push({ n: events.length, kind: 'ws', label: 'ws', body: String(frame.payload) })));
  page.on('response', async response => {
    if (!response.url().includes('/webapp2/api/v1/')) return;
    const body = await response.text().catch(() => '');
    events.push({ n: events.length, kind: 'http', label: `${response.request().method()} ${response.url().replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id').replace(/\?.*/, '')}`, body });
  });
  return events;
}
const send = async (page: Page, text: string) => {
  await page.getByRole('textbox').last().fill(text);
  await page.getByRole('button', { name: '发送消息' }).click();
};
const waitFor = async (condition: () => boolean | Promise<boolean>, what: string, timeout = 30_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('等待超时：' + what);
};
test('回复在 task.done 前不到浏览器；断网刷新后按原请求取回；每轮三次护栏、上游各一次', async () => {
  const { client } = e2e;
  const account = await e2e.createAccount('chat');
  await client.fund(account.id);
  const { page, context } = await e2e.signedInPage(account);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const events = recorder(page);
  const work = await csrfFetch(page, '/works', { kind: 'character', name: '陆时', content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  expect(work.id).toBeTruthy();
  await page.goto(pageOrigin + '/webapp2/#myCharacters');
  await page.reload();
  await page.locator('.chip--filter', { hasText: '草稿' }).click();
  await page.getByRole('button', { name: '打开陆时' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#chatRoom'));
  await page.getByText('雨夜，店门被推开。').first().waitFor({ timeout: 30_000 });
  // 第一轮：上游先扣住，回复不该出现在浏览器里。
  let release!: () => void, entered!: () => void;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  client.provider.gate = { entered, release: new Promise<void>(resolve => { release = resolve; }) };
  const checks = client.checks.length;
  await send(page, '你好');
  await arrived;
  await page.waitForTimeout(1500);
  const held = events.length;
  expect(client.provider.calls.length).toBe(1);
  expect(events.slice(0, held).some(event => event.body.includes('第1次回复'))).toBe(false);
  expect(await page.locator('body').innerText()).not.toContain('第1次回复');
  client.provider.gate = undefined;
  release();
  await page.getByText('第1次回复。').first().waitFor({ timeout: 30_000 });
  const after = events.slice(held);
  const reply = after.filter(event => event.body.includes('第1次回复'));
  expect(reply.length).toBeGreaterThan(0);
  // 回复正文最早随 task.done 到达；之前的帧与响应（订阅确认、轮询）都不含正文，也没有任何 delta 帧。
  const frames = events.filter(event => event.kind === 'ws').map(event => ({ n: event.n, ...JSON.parse(event.body) }));
  const done = frames.find(frame => frame.type === 'task.done');
  expect(done).toBeTruthy();
  expect(Math.min(...reply.map(event => event.n))).toBeGreaterThanOrEqual(done!.n);
  expect(frames.some(frame => /delta|partial|text\./.test(frame.type))).toBe(false);
  expect(events.filter(event => event.n < done!.n).some(event => event.body.includes('第1次回复'))).toBe(false);
  expect(client.provider.calls.length).toBe(1);
  const generation = (from: number) => {
    const grouped = new Map<string, string[]>();
    for (const item of client.operations(from)) grouped.set(item.request_id, [...(grouped.get(item.request_id) ?? []), `${item.direction}:${item.input_attribution}`]);
    return [...grouped.values()].filter(ops => ops.length > 1);
  };
  expect(generation(checks).length).toBe(1);
  expect(generation(checks)[0].slice().sort()).toEqual(['input:current_user', 'input:mixed_context', 'output:model_output']);
  // 第二轮：上游收到请求后断网，恢复网络并刷新页面（上游仍在处理），之后放行；页面按原请求取回结果。
  const second = client.checks.length;
  client.provider.gate = { entered: () => {}, release: new Promise<void>(resolve => { release = resolve; }) };
  await send(page, '继续');
  await waitFor(() => client.provider.calls.length === 2, '第二轮到达上游');
  await context.setOffline(true);
  await page.waitForTimeout(800);
  await context.setOffline(false);
  const submitted: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/conversations\/[^/]+\/(turns|candidates)/.test(request.url())) submitted.push(request.url()); });
  const mark = events.length;
  await page.reload();
  await waitFor(() => events.slice(mark).some(event => /GET .*\/(requests|tasks)\//.test(event.label)), '刷新后按原请求查询结果');
  await page.getByText('正在思考').first().waitFor({ timeout: 30_000 });
  expect(await page.locator('body').innerText()).not.toContain('第2次回复');
  client.provider.gate = undefined;
  release();
  await page.getByText('第2次回复。').first().waitFor({ timeout: 60_000 });
  // 刷新后只读结果，不再提交回合；上游仍只有这一次请求，消息不重复。
  expect(submitted).toEqual([]);
  expect(client.provider.calls.length).toBe(2);
  expect(generation(second).length).toBe(1);
  expect(await page.getByText('继续', { exact: true }).count()).toBe(1);
  expect(errors).toEqual([]);
}, 240_000);
