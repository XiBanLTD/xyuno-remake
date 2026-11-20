import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,mkdir} from 'node:fs/promises'

const require = createRequire(import.meta.url)
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright')
const url=process.env.DEMO_URL||'http://127.0.0.1:5186'
const browser=await chromium.launch()
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(8000)
  const remote=[],errors=[]
  page.on('request',r=>{if(/^\/(admin\/v1|api\/admin-auth|api\/admin-users)(\/|$)/.test(new URL(r.url()).pathname))remote.push(r.url())})
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000})
  await page.locator('#login-username').fill('demo')
  await page.locator('input[type=password]').fill('DemoAdmin123!')
  await page.getByRole('button',{name:'登录',exact:true}).click()
  await page.getByText('本机演示数据',{exact:true}).waitFor()
  const source=await readFile(new URL('../src/app/navigation.ts',import.meta.url),'utf8')
  const modules=[...source.matchAll(/id: "([^"]+)", title: "([^"]+)"/g)].map(([,id,title])=>({id,title}))
  async function open(id,title) {
    await page.getByRole('button',{name:'搜索页面'}).click()
    await page.getByPlaceholder('搜索页面…').fill(title)
    await page.getByRole('option',{name:title,exact:true}).click()
    await page.waitForURL(u=>u.pathname==='/'+id)
    await page.waitForFunction(()=>document.querySelector('main')?.innerText.trim().length>0)
    await page.waitForFunction(()=>!document.querySelector('main')?.innerText.match(/正在读取|正在加载|正在汇总/))
    const text=await page.locator('main').innerText()
    assert.ok(!/此操作尚未接入|未找到.*接口|发生错误|Something went wrong|未收到服务响应/.test(text),id+': '+text)
    const alert=await page.locator('main [role=alert]').allTextContents()
    assert.deepEqual(alert.filter(Boolean),[],id)
  }
  for(const {id,title} of modules){
    await open(id,title);console.log('OK',id)
    if(id==='reviews'&&process.env.DEMO_SCREENSHOTS){
      const dir=process.env.DEMO_SCREENSHOTS;await mkdir(dir,{recursive:true})
      await page.getByRole('table').getByText('林间来信',{exact:true}).waitFor()
      await page.evaluate(()=>document.fonts.ready)
      await page.screenshot({path:dir+'/reviews-desktop.png',animations:'disabled'})
      await page.setViewportSize({width:390,height:844})
      await page.screenshot({path:dir+'/reviews-mobile.png',animations:'disabled'})
      await page.setViewportSize({width:1440,height:900})
    }
  }
  const bell=page.getByRole('button',{name:/通知|消息/}).first()
  await bell.click()
  const center=page.getByRole('link',{name:/消息中心|查看全部/}).first()
  if(await center.count())await center.click()
  else await page.getByText(/查看全部消息|进入消息中心|消息中心/).last().click()
  await page.waitForURL(u=>u.pathname==='/messages')
  await open('catalog','商品与会员')
  await page.getByRole('button',{name:'新建',exact:true}).click()
  const dialog=page.getByRole('dialog')
  const name=dialog.getByRole('textbox',{name:'名称',exact:true})
  await name.fill('演示验收商品')
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  await page.getByRole('button',{name:'继续编辑',exact:true}).click()
  assert.equal(await name.inputValue(),'演示验收商品')
  const save=dialog.getByRole('button',{name:/保存|提交|确认新建/}).last()
  await save.click()
  await page.getByRole('table').getByText('演示验收商品').waitFor()
  assert.deepEqual(remote,[],'演示期间业务后端请求')
  assert.deepEqual(errors,[],'浏览器异常')
  console.log(modules.length+' 个导航入口、消息中心、商品创建与保留修改已验证；真实业务请求 0。')
}finally{await browser.close()}
