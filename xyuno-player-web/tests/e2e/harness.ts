// E2E 公共部分：隔离的 v1 Client + Vite 开发服务器（去 /webapp2 前缀转给 Client）+ Chromium。
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { expect } from 'bun:test';
import { startClient } from '../integration/client-harness';
// 默认 18083；端口被别的开发服务器占用时用 PLAYER_WEB_E2E_PORT 换一个。
export const port = Number(process.env.PLAYER_WEB_E2E_PORT) || 18083;
export const pageOrigin = `http://127.0.0.1:${port}`;
export type Account = { email: string; password: string; id: string };
export async function startE2E<T extends Awaited<ReturnType<typeof startClient>>>(name: string, start: (name: string) => Promise<T> = (n => startClient(n) as Promise<T>)) {
  const client = await start(name);
  // 页面源即 WEBAPP2_PUBLIC_ORIGIN。
  client.fixture.config.browserSession.publicOrigin = pageOrigin;
  client.fixture.config.emailAuth.publicOrigin = pageOrigin;
  const dev: ChildProcess = spawn('bunx', ['vite', 'apps/player-web', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: new URL('../../', import.meta.url).pathname, stdio: 'ignore', detached: true,
    env: { ...process.env, PLAYER_WEB_CLIENT_ORIGIN: client.fixture.base },
  });
  for (let attempt = 0; ; attempt++) {
    if (await fetch(pageOrigin + '/webapp2/').then(response => response.ok, () => false)) break;
    if (attempt > 200) throw new Error('开发服务器未启动');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const browser = await chromium.launch();
  let sequence = 0;
  /** 直接向 Client 开一个账号（页面源作 Origin，等价于网关透传）。 */
  async function createAccount(label: string): Promise<Account> {
    const email = `${label}${Date.now()}${sequence++}@qq.com`;
    const post = (path: string, body: unknown) => fetch(client.fixture.base + '/api/v1/auth/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: pageOrigin }, body: JSON.stringify(body),
    });
    expect((await post('email-code', { email })).status).toBe(200);
    const registered = await post('register', {
      email, password: 'Player-Web-Password-1', code: client.mails.at(-1)!.code, xiaohongshu_id: '9' + String(Date.now()).slice(-9) + sequence,
      consent: { terms: true, privacy: true, adult: true, version: client.emailAuth.legalVersion },
    });
    expect(registered.status).toBe(200);
    return { email, password: 'Player-Web-Password-1', id: (await registered.json() as { account_id: string }).account_id };
  }
  /** 新浏览器上下文并登录（页面里走一遍登录表单，同意协议）。 */
  async function signedInPage(account: Account): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, account);
    await page.waitForFunction(() => !document.querySelector('dialog.auth-dialog[open]'), undefined, { timeout: 30_000 });
    return { context, page };
  }
  async function stop() {
    await browser.close();
    if (dev.pid) process.kill(-dev.pid);
  }
  return { client, browser, createAccount, signedInPage, stop };
}
async function readLegal(page: Page, kind: '用户协议' | '隐私政策') {
  await page.click(`[data-legal="${kind}"]`);
  await page.locator('.auth-legal-text').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.auth-legal-text p').length > 3);
  for (let i = 0; i < 80 && await page.locator('.auth-legal-actions .auth-link').count() > 0; i++) {
    const next = page.locator('.auth-legal-actions .auth-link');
    if (await next.isDisabled()) break;
    await next.click();
  }
  await page.evaluate(() => { const el = document.querySelector('.auth-legal-text'); if (el) el.scrollTop = el.scrollHeight; });
  await page.click('.auth-legal-actions .button.primary:not([disabled])');
}
export async function signIn(page: Page, account: Account) {
  await page.goto(pageOrigin + '/webapp2/#login');
  await page.locator('#auth-email').fill(account.email);
  await page.locator('#auth-password').fill(account.password);
  await readLegal(page, '用户协议');
  await readLegal(page, '隐私政策');
  await page.locator('#auth-agreement').check();
  await page.locator('#auth-consent').check();
  await page.locator('button[type=submit]').click();
}
