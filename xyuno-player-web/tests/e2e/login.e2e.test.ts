// 浏览器里的登录与会话：Chromium 打开真实玩家端（Vite 开发服务器去前缀转给隔离的 v1 Client），
// 验证 R2（http://127.0.0.1 下 __Secure- Cookie 的写入与发送）、登录、刷新保持登录、退出，
// 以及同一账号两个浏览器上下文同时在线。
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { startClient } from '../integration/client-harness';

const port = Number(process.env.PLAYER_WEB_E2E_PORT) || 18083;
const pageOrigin = `http://127.0.0.1:${port}`;
let dev: ChildProcess | undefined;
let browser: Browser;
let client: Awaited<ReturnType<typeof startClient>>;
const account = { email: `e2e${Date.now()}@qq.com`, password: 'Player-Web-Password-1', id: '' };

beforeAll(async () => {
  client = await startClient('player_e2e');
  // 页面源即 WEBAPP2_PUBLIC_ORIGIN。
  client.fixture.config.browserSession.publicOrigin = pageOrigin;
  client.fixture.config.emailAuth.publicOrigin = pageOrigin;
  dev = spawn('bunx', ['vite', 'apps/player-web', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: new URL('../../', import.meta.url).pathname,
    stdio: 'ignore',
    detached: true,
    env: { ...process.env, PLAYER_WEB_CLIENT_ORIGIN: client.fixture.base },
  });
  for (let attempt = 0; ; attempt++) {
    if (await fetch(pageOrigin + '/webapp2/').then(response => response.ok, () => false)) break;
    if (attempt > 200) throw new Error('开发服务器未启动');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  // 直接向 Client 开一个账号（页面源作 Origin，等价于网关透传）。
  const post = (path: string, body: unknown) => fetch(client.fixture.base + '/api/v1/auth/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: pageOrigin }, body: JSON.stringify(body),
  });
  expect((await post('email-code', { email: account.email })).status).toBe(200);
  const registered = await post('register', {
    email: account.email, password: account.password, code: client.mails.at(-1)!.code, xiaohongshu_id: '9' + String(Date.now()).slice(-9),
    consent: { terms: true, privacy: true, adult: true, version: client.emailAuth.legalVersion },
  });
  expect(registered.status).toBe(200);
  account.id = (await registered.json() as { account_id: string }).account_id;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (dev?.pid) process.kill(-dev.pid);
});

async function readLegal(page: Page, kind: '用户协议' | '隐私政策') {
  await page.click(`[data-legal="${kind}"]`);
  const panel = page.locator('.auth-legal-text');
  await panel.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.auth-legal-text p').length > 3);
  for (let i = 0; i < 80 && await page.locator('.auth-legal-actions .auth-link').count() > 0; i++) {
    const next = page.locator('.auth-legal-actions .auth-link');
    if (await next.isDisabled()) break;
    await next.click();
  }
  await page.evaluate(() => { const el = document.querySelector('.auth-legal-text'); if (el) el.scrollTop = el.scrollHeight; });
  await page.click('.auth-legal-actions .button.primary:not([disabled])');
}

async function signIn(page: Page) {
  await page.goto(pageOrigin + '/webapp2/#login');
  await page.locator('#auth-email').fill(account.email);
  await page.locator('#auth-password').fill(account.password);
  await readLegal(page, '用户协议');
  await readLegal(page, '隐私政策');
  await page.locator('#auth-agreement').check();
  await page.locator('#auth-consent').check();
  await page.locator('button[type=submit]').click();
}

const signedInRequests = (page: Page) => {
  const seen: Array<{ url: string; status: number }> = [];
  page.on('response', response => { if (response.url().includes('/webapp2/api/v1/')) seen.push({ url: response.url().replace(pageOrigin, ''), status: response.status() }); });
  return seen;
};

test('登录、Cookie 属性、刷新保持登录、退出', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen = signedInRequests(page);
  await signIn(page);
  await page.waitForFunction(() => !document.querySelector('dialog.auth-dialog[open]'), undefined, { timeout: 30_000 });

  // R2：Secure Cookie 在 http://127.0.0.1 下可写入，路径 /webapp2/，HttpOnly。
  const cookies = await context.cookies(pageOrigin + '/webapp2/');
  const session = cookies.find(cookie => cookie.name === '__Secure-xyuno_session');
  expect(session).toBeTruthy();
  expect(session).toMatchObject({ path: '/webapp2/', httpOnly: true, secure: true, sameSite: 'Lax' });
  expect(seen.some(item => item.url.startsWith('/webapp2/api/v1/auth/login') && item.status === 200)).toBe(true);
  expect(seen.some(item => item.url.startsWith('/webapp2/api/v1/me') && item.status === 200)).toBe(true);

  // 刷新：Cookie 随请求发送，会话恢复，不再弹出登录框。
  seen.length = 0;
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('.navigation-rail'), undefined, { timeout: 30_000 });
  await page.waitForResponse(response => response.url().includes('/webapp2/api/v1/me') && response.status() === 200, { timeout: 30_000 });
  expect(seen.find(item => item.url.startsWith('/webapp2/api/v1/auth/session'))?.status).toBe(200);
  expect(await page.locator('dialog.auth-dialog[open]').count()).toBe(0);

  // 同一账号的第二个浏览器上下文同时在线，互不踢下线（决定 2）。
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signIn(otherPage);
  await otherPage.waitForFunction(() => !document.querySelector('dialog.auth-dialog[open]'), undefined, { timeout: 30_000 });
  const stillIn = await page.evaluate(async () => (await fetch('/webapp2/api/v1/auth/session')).status);
  expect(stillIn).toBe(200);
  await other.close();

  // 退出：设置页「退出登录」，Cookie 清除，会话接口 401。
  await page.goto(pageOrigin + '/webapp2/#settings');
  await page.getByText('退出登录').first().click();
  const logout = page.waitForResponse(response => response.url().includes('/auth/logout'), { timeout: 30_000 });
  await page.getByRole('button', { name: '退出登录' }).last().click();
  expect((await logout).status()).toBe(200);
  const after = await page.evaluate(async () => (await fetch('/webapp2/api/v1/auth/session')).status);
  expect(after).toBe(401);
  expect((await context.cookies(pageOrigin + '/webapp2/')).some(cookie => cookie.name === '__Secure-xyuno_session')).toBe(false);
  await context.close();
}, 180_000);

test('未登录访问：首页可浏览，受保护接口 401，不弹登录框也不报错', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pageOrigin + '/webapp2/');
  await page.waitForFunction(() => !!document.querySelector('.navigation-rail, .guest-welcome, .auth-dialog'), undefined, { timeout: 30_000 });
  const status = await page.evaluate(async () => (await fetch('/webapp2/api/v1/me')).status);
  expect(status).toBe(401);
  expect(errors).toEqual([]);
  await context.close();
}, 60_000);

test('登录后逐页巡检（R5）：页面无脚本错误，没有 4xx 响应（v1 不支持的请求已全部移除）', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  const failed = new Map<string, number>();
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', async response => {
    const url = response.url().replace(pageOrigin, '');
    if (!url.includes('/webapp2/api/v1/') || response.status() < 400 || response.url().endsWith('/auth/session')) return;
    const code = await response.json().then((body: { error?: { code?: string } }) => body.error?.code, () => undefined);
    failed.set(response.request().method() + ' ' + url.replace(/\?.*/, '').replace(/[0-9a-f-]{20,}/g, ':id') + ' → ' + response.status() + ' ' + code + (url.includes('?') ? ' ?' + url.split('?')[1].replace(/seed=\d+/, 'seed=N') : ''), 1);
  });
  await signIn(page);
  await page.waitForFunction(() => !document.querySelector('dialog.auth-dialog[open]'), undefined, { timeout: 30_000 });
  for (const route of ['discover', 'messages', 'myCreation', 'collection', 'personal', 'settings', 'wallet', 'notifications', 'profile?tab=wallet', 'profile?tab=activity', 'points', 'membership',
    'editProfile', 'sysMessages', 'newFollows', 'likesCollect', 'commentsAt', 'support', 'supportChat', 'supportTickets', 'charging', 'walletLedger', 'inviteReward']) {
    await page.goto(pageOrigin + '/webapp2/#' + route);
    await page.waitForTimeout(800);
  }
  console.log('R5 失败请求：\n' + [...failed.keys()].sort().join('\n'));
  console.log('R5 脚本错误：' + JSON.stringify(errors));
  expect(errors).toEqual([]);
  expect([...failed.keys()]).toEqual([]);
  await context.close();
}, 180_000);
