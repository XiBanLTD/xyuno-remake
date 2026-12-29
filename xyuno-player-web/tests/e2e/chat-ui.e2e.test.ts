// 1-9 会话界面操作（浏览器，真实 v1 Client）：重说与候选、记住这件事、分享片段、回溯；以及 R6 的 60 秒以上生成不误报失败。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { pageOrigin, startE2E } from './harness';
import { startChatClient } from '../integration/chat-harness';
let e2e: Awaited<ReturnType<typeof startE2E<Awaited<ReturnType<typeof startChatClient>>>>>;
let page: Page, conversationId: string, sessionId: string;
const errors: string[] = [], failed: string[] = [];
beforeAll(async () => { e2e = await startE2E('player_e2e_chat_ui', startChatClient); }, 120_000);
afterAll(async () => { await e2e?.stop(); });
const csrfFetch = (path: string, body: unknown) => page.evaluate(async ([path, body]) => {
  const { csrf_token } = await (await fetch('/webapp2/api/v1/auth/session')).json();
  const response = await fetch('/webapp2/api/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
  return response.json();
}, [path, body] as const);
const read = (path: string) => page.evaluate(async path => (await fetch('/webapp2/api/v1' + path)).json(), path);
const send = async (text: string) => {
  await page.getByRole('textbox').last().fill(text);
  await page.getByRole('button', { name: '发送消息' }).click();
};
const messages = async () => ((await read('/conversations/' + conversationId + '/messages?limit=50')).items as Array<{ role: string; content?: string; text?: string }>).map(item => item.role + ':' + (item.content ?? item.text ?? ''));
/** 点开某条消息的操作条。 */
const openActions = async (role: 'assistant', text: string) => {
  const toolbar = page.getByRole('toolbar', { name: '消息操作' });
  // 刚进入会话时页面还在读详情、重排消息，点击可能落在重绘之前：没出现操作条就再点一次。
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.evaluate(() => getSelection()?.removeAllRanges());
    await page.locator(`article[data-xyuno-role="${role}"]`, { hasText: text }).last().getByText(text).last().click();
    if (await toolbar.waitFor({ timeout: 2_500 }).then(() => true, () => false)) return;
  }
  throw new Error('消息操作条没有出现');
};
const location_hash = () => page.evaluate(() => location.hash);
/** 回到这场会话（不依赖浏览器历史）。 */
const openChat = async () => {
  await page.goto(pageOrigin + '/webapp2/#chatRoom?id=' + sessionId);
  await page.getByText('雨夜，店门被推开。').first().waitFor({ timeout: 30_000 });
};
const waitFor = async (condition: () => boolean | Promise<boolean>, what: string, timeout = 30_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('等待超时：' + what);
};
test('开会话并发一轮', async () => {
  const { client } = e2e;
  const account = await e2e.createAccount('chatui');
  await client.fund(account.id, 1_000_000);
  ({ page } = await e2e.signedInPage(account));
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.url().includes('/webapp2/api/v1/') && response.status() >= 400 && !response.url().endsWith('/auth/session')) failed.push(`${response.request().method()} ${response.url().replace(pageOrigin, '').replace(/[0-9a-f-]{20,}/g, ':id')} → ${response.status()}`); });
  const work = await csrfFetch('/works', { kind: 'character', name: '陆时', content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  await page.goto(pageOrigin + '/webapp2/#myCharacters');
  await page.reload();
  await page.locator('.chip--filter', { hasText: '草稿' }).click();
  await page.getByRole('button', { name: '打开陆时' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#chatRoom'));
  await page.getByText('雨夜，店门被推开。').first().waitFor({ timeout: 30_000 });
  conversationId = (await page.evaluate(async root => {
    const store: any = await import('/webapp2/@fs' + root + '/packages/web-shared/src/store.ts');
    return store.app.data.sessions.find((s: any) => s.id === store.app.route.id)?.conversationId;
  }, process.cwd()))!;
  expect(conversationId).toBeTruthy();
  sessionId = await page.evaluate(() => new URLSearchParams(location.hash.split('?')[1]).get('id')!);
  await send('你好');
  await page.getByText('第1次回复。').first().waitFor({ timeout: 30_000 });
  expect(e2e.client.provider.calls.length).toBe(1);
}, 240_000);
test('重说：生成候选，采用后替换这条回复，上游多一次生成（候选各 3 次检测）', async () => {
  const { client } = e2e;
  const checks = client.checks.length;
  await openActions('assistant', '第1次回复。');
  await page.getByRole('button', { name: '重说', exact: true }).click();
  await page.getByRole('dialog', { name: '重新生成' }).waitFor();
  await page.getByRole('button', { name: '再生成候选' }).click();
  await page.getByRole('button', { name: '候选 1' }).waitFor({ timeout: 60_000 });
  expect(client.provider.calls.length).toBe(2);
  const generation = new Map<string, number>();
  for (const item of client.operations(checks)) generation.set(item.request_id, (generation.get(item.request_id) ?? 0) + 1);
  expect([...generation.values()].filter(count => count > 1)).toEqual([3]);
  await page.getByRole('button', { name: '采用', exact: true }).click();
  await page.getByRole('dialog', { name: '重新生成' }).waitFor({ state: 'hidden', timeout: 30_000 });
  await page.getByText('第2次回复。').first().waitFor({ timeout: 30_000 });
  expect(await page.getByText('第1次回复。').count()).toBe(0);
  expect((await messages()).filter(row => row.startsWith('assistant:')).at(-1)).toContain('第2次回复。');
  expect(client.provider.calls.length).toBe(2);
}, 240_000);
test('记住这件事：加入本会话记忆，记忆页可见，服务端可读', async () => {
  await openActions('assistant', '第2次回复。');
  await page.getByRole('button', { name: '记住这件事' }).click();
  await page.getByText('已加入本会话记忆，可在记忆页面编辑。').waitFor({ timeout: 30_000 });
  const memory = await waitForMemory();
  expect(memory).toContain('第2次回复。');
  await page.goto(pageOrigin + '/webapp2/#memories?id=' + sessionId);
  await page.getByText('第2次回复。').first().waitFor({ timeout: 30_000 });
});
async function waitForMemory() {
  let text = '';
  await waitFor(async () => {
    const result = await read('/conversations/' + conversationId + '/memories');
    text = JSON.stringify(result);
    return text.includes('第2次回复。');
  }, '记忆保存到服务端');
  return text;
}
test('分享片段：选中消息生成分享，分享页读到，服务端的分享只含选中的消息', async () => {
  await openChat();
  await page.getByRole('button', { name: '快捷工具栏', exact: true }).click();
  await page.getByLabel('快捷工具栏面板').waitFor();
  // 会话详情读完后"分享"才可用。
  const shareButton = page.getByRole('button', { name: '分享', exact: true });
  await waitFor(() => shareButton.isEnabled(), '分享按钮可用');
  await shareButton.click();
  const dialog = page.getByRole('dialog', { name: '分享对话片段' });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: '清空' }).click();
  await dialog.getByText('第2次回复。').click();
  const created = page.waitForResponse(response => /\/conversations\/[^/]+\/shares$/.test(response.url()) && response.request().method() === 'POST', { timeout: 30_000 });
  await dialog.getByRole('button', { name: '分享 1 条' }).click();
  const share = await (await created).json() as { id: string };
  await page.waitForFunction(() => location.hash.startsWith('#historyShare'));
  await page.getByText('第2次回复。').first().waitFor({ timeout: 30_000 });
  const stored = await read('/shares/' + share.id);
  expect(JSON.stringify(stored)).toContain('第2次回复。');
  expect(JSON.stringify(stored)).not.toContain('你好');
});
test('回溯：回到最后一条回复之前，移除这条消息及之后的消息，用户消息保留', async () => {
  await openChat();
  await openActions('assistant', '第2次回复。');
  await page.getByRole('button', { name: '回溯', exact: true }).click();
  await page.getByRole('dialog', { name: '确认回溯' }).waitFor();
  const rolled = page.waitForResponse(response => /\/conversations\/[^/]+\/rollback$/.test(response.url()) && response.request().method() === 'POST', { timeout: 30_000 });
  await page.getByRole('button', { name: '确认回溯' }).click();
  expect((await rolled).status()).toBe(200);
  await page.getByText('第2次回复。').first().waitFor({ state: 'hidden', timeout: 30_000 });
  const rows = await messages();
  expect(rows.some(row => row.includes('第2次回复。'))).toBe(false);
  expect(rows.some(row => row.startsWith('user:') && row.includes('你好'))).toBe(true);
});
test('R6：上游扣住 70 秒，页面一直是"正在思考"，不报失败，也不提前出现回复；放行后正常显示', async () => {
  const { client } = e2e;
  let release!: () => void, entered!: () => void;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  client.provider.gate = { entered, release: new Promise<void>(resolve => { release = resolve; }) };
  const before = client.provider.calls.length;
  const unexpected: string[] = [];
  const watch = (response: import('playwright-core').Response) => { if (response.url().includes('/webapp2/api/v1/') && response.status() >= 400) unexpected.push(response.status() + ' ' + response.url()); };
  page.on('response', watch);
  await send('说得久一点');
  await arrived;
  expect(client.provider.calls.length).toBe(before + 1);
  const started = Date.now();
  const pageText = () => page.locator('body').innerText();
  // 默认等 70 秒（R6）；调试时可用 CHAT_HOLD_MS 缩短。
  while (Date.now() - started < Number(process.env.CHAT_HOLD_MS ?? 70_000)) {
    await page.waitForTimeout(5_000);
    const text = await pageText();
    expect(text).toContain('正在思考');
    for (const bad of ['失败', '超时', '请稍后重试', '未收到回复', '正在输出', '第3次回复', '第4次回复']) expect([bad, text.includes(bad)]).toEqual([bad, false]);
  }
  expect(await page.locator('[role=alert]').count()).toBe(0);
  client.provider.gate = undefined;
  release();
  await page.getByText(/第\d次回复。/).last().waitFor({ timeout: 60_000 });
  expect(client.provider.calls.length).toBe(before + 1);
  page.off('response', watch);
  expect(unexpected).toEqual([]);
  expect(errors).toEqual([]);
  expect(failed).toEqual([]);
}, 240_000);
