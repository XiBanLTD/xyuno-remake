import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';

// Actual App + router + page; no SMTP, accounts, keys or real user data.
test('email auth pages: validation, service failures, navigation, legal modal and responsive themes', { timeout: 180000 }, async t => {
  const artifacts = resolve(process.env.XINYUZHOU_TEST_ARTIFACTS || '../.runtime/artifacts/webapp2/email-auth-v2', 'auth-layout');
  await mkdir(artifacts, { recursive: true });
  const vite = await createServer({ configFile: false, root: resolve('.'), base: '/webapp2/',
    cacheDir: resolve('../.runtime/vite-email-auth'), plugins: [vue()], server: { host: '127.0.0.1', port: 0, hmr: false } });
  await vite.listen(); t.after(() => vite.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 844 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const errors = [], writes = [];
  let failLegal = false, emailEnabled = true;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/legal.json', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().url());
    return route.fulfill({ status: failLegal ? 503 : 200, json: { version: 'test-legal-v1', documents: [
      { id: 'terms', title: '内测协议', blocks: Array.from({length:35}, (_, i) => ({ text: `受控协议测试正文第 ${i + 1} 段。完整阅读后才能确认，关闭不会自动同意。` })) },
      { id: 'privacy', title: '隐私政策', blocks: [{ text: '受控隐私政策正文。' }] },
    ] } });
  });
  await page.route('**/api/v1/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().url());
    if (route.request().url().endsWith('/auth/capabilities'))
      return route.fulfill({ json: { email: emailEnabled, registration: emailEnabled, password_reset: false } });
    if (route.request().url().endsWith('/auth/session'))
      return route.fulfill({ status: 401, json: { error: { code: 'unauthenticated', message: 'No fixture session' } } });
    if (route.request().url().includes('/auth/'))
      return route.fulfill({ status: 503, json: { error: { code: 'email_unavailable', message: '受控认证服务暂不可用，请稍后重试。' } } });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/webapp2/`;
  await page.goto(url + '#login');
  const button = name => page.locator('.auth-dialog[open]').getByRole('button', { name, exact: true });
  const input = key => page.locator('#auth-' + key);
  await input('email').waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('.global-header,.navigation-rail,.mobile-navigation').count(), 0);
  assert.equal(await page.getByPlaceholder('sk-…').count(), 0);
  await button('登录').click();
  assert.equal(await input('email').evaluate(el => el === document.activeElement), true);
  await input('email').fill('invalid'); await input('password').fill('test-password');
  await button('登录').click(); assert.equal(await page.getByText('请输入正确的邮箱地址。').count(), 1);
  await input('email').fill('auth-preview@qq.com');
  await button('显示密码').click(); assert.equal(await input('password').getAttribute('type'), 'text');
  await button('隐藏密码').click(); assert.equal(await input('password').getAttribute('type'), 'password');
  await button('登录').click(); assert.equal(await button('《用户协议》').evaluate(el => el === document.activeElement), true);
  const agreement = page.getByRole('checkbox', {name:'同意用户协议和隐私政策',exact:true});
  assert.equal(await agreement.isDisabled(),true);
  const read = async (kind, long = false) => {
    await button(`《${kind}》`).click();
    await page.waitForFunction(() => !document.querySelector('.auth-legal-text')?.textContent.includes('正在读取'));
    assert.equal(await page.locator('dialog[open]').count(),1,'legal reading replaces, never stacks, the auth modal');
    if (long) {
      assert.equal(await button('已读完，返回').isDisabled(),true);
      await page.locator('.auth-legal-text').evaluate(el=>{el.scrollTop=el.scrollHeight;el.dispatchEvent(new Event('scroll'));});
    }
    await button('已读完，返回').click();
    assert.equal(await agreement.isChecked(),false,'reading must not silently check consent');
  };
  // Closing a long document without reading must never unlock consent.
  await button('《用户协议》').click(); await page.getByText('受控协议测试正文第 1 段。完整阅读后才能确认，关闭不会自动同意。',{exact:true}).waitFor();
  await button('关闭协议').click();
  assert.equal(await agreement.isDisabled(),true);
  await read('用户协议',true);
  assert.equal(await agreement.isDisabled(),true,'both documents must be read before the shared checkbox unlocks');
  await input('consent').check(); await button('登录').click();
  assert.equal(await button('《隐私政策》').evaluate(el=>el===document.activeElement),true,'one agreement cannot satisfy both');
  await read('隐私政策');
  await agreement.check();
  await input('consent').check(); await button('登录').click();
  assert.match(await page.locator('.auth-form .status-banner[role="status"]').textContent(), /受控认证服务暂不可用/);
  assert.equal(await input('password').inputValue(), 'test-password');
  await button('立即注册').click(); await input('code').waitFor();
  assert.equal(await input('email').inputValue(), 'auth-preview@qq.com');
  assert.equal(await input('password').inputValue(), '');
  await input('email').fill('test@example.com'); await button('发送验证码').click();
  assert.equal(await page.getByText('目前仅支持 QQ 邮箱注册。').count(), 1);
  await input('email').fill('auth-preview@qq.com'); await button('发送验证码').click();
  assert.match(await page.locator('.auth-form .status-banner[role="status"]').textContent(), /受控认证服务暂不可用/);
  assert.equal(await button('发送验证码').isEnabled(), true, 'no fake cooldown');
  await input('code').fill('abcd'); await input('password').fill('short'); await input('confirm').fill('wrong');
  await button('改用内测邀请码').click();
  await input('invitation').fill('!'); await button('注册').click();
  for (const text of ['请输入 4 位数字验证码。', '密码至少需要 8 位。', '两次输入的密码不一致。', '请输入有效的内测邀请码。']) assert.equal(await page.getByText(text, { exact: true }).count(), 1);
  await input('code').fill('1234'); await input('password').fill('test-password'); await input('confirm').fill('test-password'); await input('invitation').fill('');
  await button('注册').click(); assert.equal(await input('invitation').evaluate(el => el === document.activeElement), true);
  await input('invitation').fill('ABCDEF12345678901234');
  await button('注册').click(); assert.match(await page.locator('.auth-form .status-banner[role="status"]').textContent(), /受控认证服务暂不可用/);
  assert.equal(await page.getByText(/实名核验|第 1\/2 步|下一步/).count(), 0);
  assert.equal(await page.evaluate(() => Object.values(localStorage).some(v => /auth-preview@qq.com|test-password/.test(v))), false);
  assert.equal(await page.evaluate(async () => (await import('/webapp2/src/store.ts')).app.authenticated), false);
  // Native modal keyboard containment, focus return, error and retry.
  await button('《用户协议》').click(); await page.getByText('受控协议测试正文第 1 段。完整阅读后才能确认，关闭不会自动同意。',{exact:true}).waitFor();
  assert.equal(await page.getByRole('heading', { name: '内测协议', exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('dialog')), true, 'native modal never focuses background controls'); }
  await page.keyboard.press('Escape');
  await page.locator('.auth-legal-body').waitFor({state:'hidden'});
  assert.equal(await button('《用户协议》').evaluate(el => el === document.activeElement), true);
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden','returning to auth retains modal scroll lock');
  failLegal = true; await button('《隐私政策》').click(); await button('重新加载协议').waitFor();
  failLegal = false; await button('重新加载协议').click(); await page.getByText('受控隐私政策正文。').waitFor();
  await button('已读完，返回').click(); assert.equal(await input('password').inputValue(), 'test-password');
  await page.goBack(); await input('email').waitFor();
  assert.equal(await button('忘记密码？').count(), 0);
  await page.goto(url + '#forgot'); await button('返回登录').click(); await input('email').waitFor();
  // Existing authOpen callers now use a page and Back returns to the caller.
  await page.evaluate(async () => { const s = await import('/webapp2/src/store.ts'); s.navigate('profile'); });
  await page.locator('.guest-page').waitFor();
  await page.locator('.guest-page').getByRole('button', { name: '登录', exact: true }).click(); await input('email').waitFor();
  await button('返回上一页').click();
  await page.waitForFunction(() => location.hash === '#profile');
  await page.locator('.guest-page').waitFor();
  await page.waitForFunction(()=>document.body.style.overflow!=='hidden');
  await page.waitForFunction(()=>document.activeElement===document.querySelector('.guest-page button'));

  const layouts = [];
  for (const route of ['login', 'register', 'discover']) {
    await page.goto(url + '#' + route); await page.locator(route==='discover'?'.guest-page':'.auth-dialog[open]').waitFor();
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.page-frame')).opacity==='1');
    for (const width of [320, 360, 375, 390, 430, 768, 1024, 1440]) for (const scale of [1, 1.2, 2]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(scale => document.documentElement.style.setProperty('--fs', String(scale)), scale);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if(route!=='discover')assert.equal(await page.locator('.auth-dialog').evaluate(el=>el.scrollWidth>el.clientWidth+1),false,`modal overflow ${width}/${scale}`);
      layouts.push({ route, width, scale, overflow });
      assert.equal(overflow, false, `${route} / ${width} / ${scale}`);
      if (scale === 1 && [375, 1440].includes(width)) await page.screenshot({ path: resolve(artifacts, `${route}-${width}.png`), fullPage: true });
      if(route!=='discover') {
        await page.locator('.auth-form>.primary').scrollIntoViewIfNeeded();
        assert.equal(await page.locator('.auth-form>.primary').evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;}),true,'submit remains reachable at large font sizes');
        if(route==='register'&&scale===1&&width===375)await page.screenshot({path:resolve(artifacts,'register-375-bottom.png'),fullPage:true});
        await page.locator('.auth-dialog').evaluate(el=>el.scrollTop=0);
      }
    }
  }
  for(const route of ['messages','myCreation','shelf','profile']) {
    await page.goto(url+'#'+route); await page.locator('.guest-page').waitFor();
    assert.equal(await page.locator('.role-card,.feed-conversation,.discovery-grid').count(),0,'guests never receive built-in/demo content');
  }
  await page.goto(url+'#splash'); await page.locator('.auth-stagger').first().waitFor();
  assert.ok(['none','auth-fade-in'].includes(await page.locator('.auth-stagger').first().evaluate(el => getComputedStyle(el).animationName)));
  const started=Date.now(); await page.waitForTimeout(1100); assert.equal(new URL(page.url()).hash,'#splash');
  await page.waitForURL('**/#discover'); assert.ok(Date.now()-started>=1700,'two second hold before redirect');
  await page.locator('.guest-page').waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.guest-page').parentElement).opacity==='1');
  await page.goto(url+'?preview=splash', {waitUntil:'domcontentloaded'}); await page.locator('.auth-splash').waitFor();
  await page.waitForURL(url=>url.hash==='#discover'); await page.reload(); await page.locator('.auth-splash').waitFor();
  assert.equal(new URL(page.url()).hash,'#splash','preview URL replays on reload while preserving normal in-app navigation');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(url+'#splash'); await page.locator('.auth-stagger').first().waitFor();
  assert.deepEqual(await page.locator('.auth-stagger').evaluateAll(els=>els.map(el=>getComputedStyle(el).animationDelay)),['0s','0.07s','0.14s']);
  await page.screenshot({path:resolve(artifacts,'splash-375.png'),fullPage:true});
  await page.evaluate(() => document.documentElement.dataset.motion = 'reduced');
  assert.ok(['none','auth-fade-in'].includes(await page.locator('.auth-stagger').first().evaluate(el => getComputedStyle(el).animationName)));
  await page.evaluate(() => document.documentElement.dataset.motion = 'full');
  await page.getByRole('button',{name:'跳过开屏',exact:true}).click(); await page.waitForFunction(() => location.hash === '#discover');
  await page.evaluate(async () => { (await import('/webapp2/src/store.ts')).app.ready = false; });
  await page.locator('.auth-startup').getByRole('button',{name:'跳过开屏',exact:true}).click(); assert.equal(await page.locator('.auth-startup').count(), 0);
  await page.evaluate(async () => { (await import('/webapp2/src/store.ts')).app.ready = true; });
  await page.goto(url+'#splash'); await page.locator('.auth-splash').waitFor();
  await page.evaluate(async()=>{(await import('/webapp2/src/store.ts')).navigate('login');});
  await input('email').waitFor(); await page.waitForTimeout(2200);
  assert.equal(new URL(page.url()).hash,'#login','cancelled splash timer cannot hijack a different route');
  // Existing authenticated sessions retain the actual discovery page.
  await page.evaluate(async()=>{const s=await import('/webapp2/src/store.ts');s.app.authenticated=true;s.navigate('discover');});
  await page.locator('.discovery-page').waitFor();

  // Theme contrast of actual text backgrounds: temporarily hide glyphs only,
  // then sample rendered pixels behind the centre of each control/text line.
  await page.goto(url + '#register'); await input('email').waitFor();
  await page.setViewportSize({ width: 375, height: 1200 });
  const presets = [['蔷薇',335,64],['晚樱',350,52],['杏子',24,66],['藤萝',275,49],['青岚',165,44],['雾蓝',215,48],['茶白',42,35],['暮紫',250,48],['灰度',335,0], ...Array.from({ length: 12 }, (_,i) => ['色相'+i*30,i*30,50])];
  const contrasts = [];
  for (const [name,hue,saturation] of presets) for (const mode of ['light','dark']) {
    await page.evaluate(async p => { const { app } = await import('/webapp2/src/store.ts'); Object.assign(app.data.preferences,p); const { applyPlatformTheme } = await import('/webapp2/src/services/platform-theme.ts'); document.documentElement.dataset.theme = p.mode; applyPlatformTheme(document.documentElement,p); document.documentElement.style.setProperty('--fs','1'); }, { hue,saturation,mode,glass:37.5 });
    await page.waitForTimeout(220);
    const selectors = '.auth-header h1,.auth-field>label,.auth-code,.auth-switch,.auth-form>.primary,.auth-consent label,.auth-agreement-copy>label,.auth-agreement-row .auth-link';
    const samples = await page.locator(selectors).evaluateAll(els => els.map(el => { const r=el.getBoundingClientRect(); return { name:el.className || el.tagName,color:getComputedStyle(el).color,x:r.x+r.width/2,y:r.y+r.height/2+scrollY }; }));
    const hidden = await page.addStyleTag({content:'.auth-page :is(h1,h2,p,label,button){transition:none!important;color:transparent!important;text-shadow:none!important}.auth-brand{visibility:hidden!important}'});
    const png = await page.screenshot({fullPage:true}); await hidden.evaluate(el => el.remove());
    const measured = await page.evaluate(async ({samples,png}) => {
      const img=new Image(); img.src='data:image/png;base64,'+png; await img.decode();
      const canvas=document.createElement('canvas'); canvas.width=img.width;canvas.height=img.height; const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
      const color=document.createElement('canvas').getContext('2d');
      const lum=rgb=>rgb.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
      return samples.map(s=>{color.clearRect(0,0,1,1);color.fillStyle=s.color;color.fillRect(0,0,1,1);const fg=lum([...color.getImageData(0,0,1,1).data]);const bg=lum([...ctx.getImageData(Math.floor(s.x),Math.floor(s.y),1,1).data]);return {name:s.name,ratio:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)};});
    },{samples,png:png.toString('base64')});
    contrasts.push({name,mode,measured});
    if (!name.startsWith('色相')) await page.screenshot({path:resolve(artifacts,`register-${name}-${mode}.png`),fullPage:true});
  }
  await writeFile(resolve(artifacts,'audit.json'),JSON.stringify({layouts,contrasts,errors,writes},null,2));
  assert.deepEqual(contrasts.flatMap(r=>r.measured.filter(m=>m.ratio<4.5).map(m=>`${r.name}/${r.mode}/${m.name}: ${m.ratio}`)),[]);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes.map(url => new URL(url).pathname.split('/').at(-1)), ['login', 'email-code', 'register']);
  emailEnabled = false;
  await page.reload();
  await page.getByText('暂时无法登录，请稍后重试。', { exact: true }).waitFor();
  assert.equal(await button('注册').isDisabled(), true);
  assert.equal(await button('发送验证码').isDisabled(), true);
  assert.equal(writes.length, 3, 'Disabled auth cannot issue any request');
});
