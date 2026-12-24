// Local synthetic taxonomy terms only. Real browser + real HTTP; response loss is injected after a real write.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
// playwright 来自 xyuno-client/legacy 的 devDependency（先在该目录 bun install）；PLAYWRIGHT_MODULE 可指向其他安装。
const {chromium}=createRequire(new URL('../../xyuno-client/legacy/package.json',import.meta.url))(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5175',dir='.runtime/taxonomy-browser',results=[];
mkdirSync(dir,{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:'/Users/markqin/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell'});
try {
 for (const version of ['v1','v0']) {
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
  await context.addCookies([{name:'xyuno-ui-theme',value:'light',url:origin}]);page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/work-categories');
  if(version==='v0')await page.getByRole('button',{name:'v0 · xyuno',exact:true}).click();
  if(version==='v1')await page.getByRole('button',{name:'Token 登录',exact:true}).click();
  await page.locator('input[name=secret]').fill(readFileSync(version==='v0'?'.runtime/business-v0-local/admin.token':'.runtime/dev-admin/service.token','utf8').trim());
  await page.getByRole('button',{name:'登录',exact:true}).click();try{await page.locator('a[href="/work-categories"]').first().waitFor({state:'attached'});}catch(e){console.log(version+' login state:',await page.locator('body').innerText());throw e;}
  await page.waitForTimeout(2500);await page.evaluate(()=>{history.pushState({},'','/work-categories');window.dispatchEvent(new PopStateEvent('popstate'));});try{await page.getByRole('table',{name:'作品分类'}).waitFor();}catch(e){console.log(version+' list state:',await page.locator('body').innerText());throw e;}
  assert.ok(await page.getByRole('cell',{name:'近代现代',exact:true}).count());
  await page.waitForTimeout(350);await page.screenshot({animations:'disabled',path:dir+'/'+version+'-categories.png'});
  // Disable only this harness's previously interrupted synthetic fixtures.
  const base=origin+(version==='v0'?'/business-targets/v0':'/admin/v1')+'/product/taxonomy',auth=readFileSync(version==='v0'?'.runtime/business-v0-local/admin.token':'.runtime/dev-admin/service.token','utf8').trim();
  const prior=await (await page.request.get(base+'?kind=category',{headers:{Authorization:'Bearer '+auth,Origin:origin}})).json();
  for(const term of (prior.data??prior).items.filter(x=>/^本地验证v[01]\d{7}(改)?$/.test(x.name)&&x.enabled)){const body=Object.fromEntries(['kind','name','aliases','scope','create_visible','discover_visible','create_order','discover_order','revision'].map(k=>[k,term[k]]));const r=await page.request.patch(base+'/'+term.id,{headers:{Authorization:'Bearer '+auth,'Idempotency-Key':crypto.randomUUID(),Origin:origin},data:{...body,enabled:false}});assert.equal(r.status(),200);}
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByRole('button',{name:'新增作品分类',exact:true}).click();let dialog=page.getByRole('dialog').last();
  await page.keyboard.press('Escape');assert.equal(await page.getByRole('dialog').count(),0);
  await page.getByRole('button',{name:'新增作品分类',exact:true}).click();dialog=page.getByRole('dialog').last();
  await dialog.getByLabel('名称',{exact:true}).fill('尚未保存');await dialog.getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('button',{name:'继续编辑',exact:true}).click();assert.equal(await dialog.getByLabel('名称',{exact:true}).inputValue(),'尚未保存');
  await dialog.getByLabel('名称',{exact:true}).fill('');await page.keyboard.press('Escape');assert.equal(await page.getByRole('dialog').count(),0);
  const name='本地验证'+version+Date.now().toString().slice(-7);
  await page.getByRole('button',{name:'新增作品分类',exact:true}).click();dialog=page.getByRole('dialog').last();await dialog.getByLabel('名称',{exact:true}).fill(name);await dialog.getByLabel('创建页顺序',{exact:true}).fill('912');await dialog.getByLabel('发现页顺序',{exact:true}).fill('813');
  let captured,responseStatus;
  const endpoint='**/'+(version==='v0'?'business-targets/v0':'admin/v1')+'/product/taxonomy';
  await page.route(endpoint,async route=>{if(route.request().method()!=='POST')return route.continue();captured={headers:route.request().headers(),body:route.request().postData()};const response=await route.fetch();responseStatus=response.status();await route.abort('failed');});
  await dialog.getByRole('button',{name:'提交',exact:true}).click();await dialog.getByRole('button',{name:'重试原请求',exact:true}).waitFor();assert.equal(responseStatus,200);
  await page.keyboard.press('Escape');assert.equal(await page.getByRole('dialog').count(),1);await page.unroute(endpoint);
  const replay=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/product/taxonomy'));await dialog.getByRole('button',{name:'重试原请求',exact:true}).click();const result=await replay;assert.equal(result.status(),200);assert.equal(result.request().headers()['idempotency-key'],captured.headers['idempotency-key']);assert.equal(result.request().postData(),captured.body);
  const row=page.getByRole('row').filter({has:page.getByRole('cell',{name,exact:true})});await row.getByRole('button',{name:'编辑',exact:true}).click();dialog=page.getByRole('dialog').last();
  await dialog.getByLabel('名称',{exact:true}).fill(name+'改');await dialog.getByLabel('追加别名',{exact:true}).fill(name+'别名');await dialog.getByLabel('启用',{exact:true}).uncheck();await dialog.getByLabel('创建页展示',{exact:true}).uncheck();await dialog.getByLabel('发现页展示',{exact:true}).uncheck();await dialog.getByRole('button',{name:'保存修改',exact:true}).click();
  const updated=page.getByRole('row').filter({has:page.getByRole('cell',{name:name+'改',exact:true})});try{await updated.waitFor();}catch(e){console.log('Update error:',(await page.locator('body').innerText()).slice(-3500));await page.waitForTimeout(350);await page.screenshot({animations:'disabled',path:dir+'/failure.png'});throw e;}assert.ok((await updated.innerText()).includes('已停用'));assert.ok((await updated.innerText()).includes('隐藏 · 顺序 912'));assert.ok((await updated.innerText()).includes('隐藏 · 顺序 813'));assert.ok((await updated.innerText()).includes(name));
  await updated.getByRole('button',{name:'编辑',exact:true}).click();dialog=page.getByRole('dialog').last();assert.equal(await dialog.locator('textarea').first().isDisabled(),true);assert.ok((await dialog.locator('textarea').first().inputValue()).includes(name));await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.evaluate(()=>{history.pushState({},'','/recommended-tags');window.dispatchEvent(new PopStateEvent('popstate'));});await page.getByRole('table',{name:'推荐标签'}).waitFor();assert.ok(await page.getByRole('cell',{name:'剧情向',exact:true}).count());await page.waitForTimeout(350);await page.screenshot({animations:'disabled',path:dir+'/'+version+'-tags.png'});
  await page.getByRole('button',{name:'新增推荐标签',exact:true}).click();dialog=page.getByRole('dialog').last();await dialog.getByLabel('名称',{exact:true}).fill('窄屏草稿');await page.setViewportSize({width:390,height:844});await page.waitForTimeout(350);await page.screenshot({animations:'disabled',path:dir+'/'+version+'-mobile-dialog.png'});await page.keyboard.press('Escape');await page.getByRole('button',{name:'放弃修改',exact:true}).click();
  await page.emulateMedia({colorScheme:'dark'});await page.evaluate(()=>document.documentElement.classList.add('dark'));await page.waitForTimeout(350);await page.screenshot({animations:'disabled',path:dir+'/'+version+'-mobile-dark.png'});assert.deepEqual(errors,[]);results.push({version,syntheticTerm:name+'改',cases:['real seed list','unchanged Esc','dirty continue and restored close','real create lost response then original-key replay','rename keeps alias','disable independent surfaces and order','readonly history','tags list','mobile dialog','dark mobile'],errors});await context.close();
 }
}finally{writeFileSync(dir+'/results.json',JSON.stringify({at:new Date().toISOString(),results,origin,scope:'Verified local development services only; synthetic taxonomy entries left disabled; no production or user client changes'},null,2));await browser.close();}
console.log(JSON.stringify({passed:results.length,results}));
