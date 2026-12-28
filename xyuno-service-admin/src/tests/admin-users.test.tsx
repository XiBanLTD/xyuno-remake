import '../../../xyuno-business-admin/src/tests/ui-controls'
// @vitest-environment jsdom
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {toast} from 'sonner'
import {AdminUsers} from '../features/admin-users'
import {AdminClient,ApiError} from '../api/client'
import {invalidateReadSnapshots} from '@xinyuzhou/admin-ui'

vi.mock('sonner',()=>({toast:{error:vi.fn()}}))
const {request,mode}=vi.hoisted(()=>({request:vi.fn(),mode:{preview:false,legacy:false}}))
const client=new AdminClient('/platform-api','fixture')
client.request=request
vi.mock('../api/session',()=>({get legacyAuth(){return mode.legacy},useSession:()=>({platform:client,preview:mode.preview,bootstrap:{principal:{id:'root'}}})}))
vi.mock('@tanstack/react-router',async(importOriginal)=>({
 ...await importOriginal<typeof import('@tanstack/react-router')>(),
 Link:({children}:{children:string})=><a>{children}</a>
}))
let root:Root,host:HTMLElement
const account={id:'dealer-a',name:'代理商 A',role:'dealer',disabled:false,username:'dealer.a',revision:7,password_enabled:false,token_enabled:true,last_login_at:null,phone_masked:null}
beforeEach(()=>{
 (globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true
 invalidateReadSnapshots()
 vi.mocked(toast.error).mockClear()
 mode.preview=false;mode.legacy=false
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
})

it.each(['preview','legacy'] as const)('skips account requests in %s mode even when a client exists',async(key)=>{
 mode[key]=true
 await act(async()=>root.render(<AdminUsers/>))
 expect(request).not.toHaveBeenCalled()
 expect(host.querySelector('[role="status"]')?.textContent).toContain(key==='preview'?'布局预览':'旧管理口令')
})

it('retries a failed filtered read and clears the filter when it returns no accounts',async()=>{
 request.mockResolvedValueOnce({items:[account],next_cursor:null})
   .mockRejectedValueOnce(new ApiError('请稍后重试',503))
   .mockResolvedValueOnce({items:[],next_cursor:null})
   .mockResolvedValueOnce({items:[account],next_cursor:null})
 await act(async()=>root.render(<AdminUsers/>))
 await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="筛选状态，全部"]')!.click())
 const disabled = [...document.querySelectorAll('label')].find(label => label.textContent === '已停用')!
 await act(async()=>disabled.querySelector<HTMLElement>('[role=checkbox]')!.click())
 expect(new URL(request.mock.lastCall![0],'http://fixture').searchParams.get('statuses')).toBe('disabled')
 expect(host.querySelector('[role="alert"]')).toBeNull()
 expect(host.textContent).not.toContain('请稍后重试')
 expect(host.textContent).not.toContain('没有符合条件的管理员账号')
 expect(toast.error).toHaveBeenCalledExactlyOnceWith('读取列表失败',expect.objectContaining({description:'请稍后重试'}))
 await click('重新加载')
 expect(request.mock.calls[2][0]).toBe(request.mock.calls[1][0])
 expect(host.querySelector('[role="status"]')?.textContent).toContain('没有符合条件的管理员账号')
 await click('清除筛选')
 expect(new URL(request.mock.lastCall![0],'http://fixture').searchParams.has('statuses')).toBe(false)
 expect(host.querySelector('tbody')?.textContent).toContain(account.name)
})
afterEach(async()=>{await act(async()=>root.unmount());host.remove();request.mockReset()})
async function click(text:string){
 const button=[...document.querySelectorAll('button')].find(b=>b.textContent===text)
 expect(button).toBeDefined()
 await act(async()=>button!.click())
}
it('reconciles an uncertain password ticket by its original request ID before another issue or dismissal',async()=>{
 let issuedId=''
 request.mockImplementation(async(path:string,body?:{request_id:string})=>{
  if(path.startsWith('/admin-users?'))return {items:[account],next_cursor:null}
  if(path==='/admin-users/dealer-a')return account
  if(path.endsWith('/sessions'))return {items:[]}
  if(path.endsWith('/password-setup')){
   issuedId=body!.request_id
   throw new ApiError('结果未知',0,true)
  }
  if(path.endsWith('/password-setup/'+issuedId))return {issued:true,consumed:false}
  throw new Error('未预期的请求')
 })
 await act(async()=>root.render(<AdminUsers/>))
 await click('详情与安全');await click('签发密码设置凭据');await click('确认')
 expect(issuedId).toBeTruthy();await click('取消')
 expect(document.querySelector('[role="dialog"]')).not.toBeNull()
 await click('重新核实资料与会话')
 expect(request.mock.calls.filter(([path])=>path.endsWith('/password-setup'))).toHaveLength(1)
 expect(document.body.textContent).toContain('原明文无法再次显示')
 await click('取消')
 expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('tells the session list is cut at the latest 100 when the server reports more',async()=>{
 const session={id:'s1',login_method:'password',created_at:'2026-12-28T00:00:00Z',expires_at:'2026-12-28T08:00:00Z',revoked_at:null}
 request.mockImplementation(async(path:string)=>{
  if(path.startsWith('/admin-users?'))return {items:[account],next_cursor:null}
  if(path==='/admin-users/dealer-a')return account
  if(path.endsWith('/sessions'))return {items:[session],has_more:true}
  throw new Error('未预期的请求')
 })
 await act(async()=>root.render(<AdminUsers/>))
 await click('详情与安全')
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain('仅显示最近 1 条会话，更早的记录未列出。')
})
it('jumps directly to an administrator page and resets to page one when the limit changes', async () => {
 const accounts=Array.from({length:45},(_,i)=>({...account,id:'dealer-'+(i+1), name:'管理员 '+(i+1)}))
 request.mockImplementation(async(path:string)=>{
   const params=new URL(path,'http://fixture').searchParams
   const limit=Number(params.get('limit')),offset=(Number(params.get('page'))-1)*limit
   return {items:accounts.slice(offset,offset+limit), total:accounts.length, next_cursor:offset+limit<accounts.length?String(offset+limit):null}
 })
 await act(async()=>root.render(<AdminUsers/>))
 expect(host.querySelectorAll('tbody tr')).toHaveLength(10)
 const chooser = () => host.querySelector<HTMLSelectElement>('select[aria-label="选择页码"]')!
 const goTo = async (page:number) => act(async()=>{chooser().value=String(page);chooser().dispatchEvent(new Event('change',{bubbles:true}))})
 expect(Array.from(chooser().options,o=>o.value)).toEqual(['1','2','3','4','5'])
 await goTo(5)
 expect(host.querySelector('tbody tr td')?.textContent).toBe('41')
 await goTo(2)
 expect(host.querySelectorAll('tbody tr')).toHaveLength(10)
 expect(host.querySelector('tbody tr td')?.textContent).toBe('11')
 expect(host.querySelector('nav')?.textContent).toContain('第 2 / 5 页')
 await goTo(3)
 await goTo(1)
 expect(Array.from(chooser().options,o=>o.value)).toEqual(['1','2','3','4','5'])
 await goTo(3)
 expect(new URL(request.mock.lastCall![0],'http://fixture').searchParams.get('page')).toBe('3')
 await click('上一页')
 expect(host.querySelectorAll('tbody tr')).toHaveLength(10)
 const limit=host.querySelector<HTMLSelectElement>('nav select')!
 await act(async()=>{limit.value='20';limit.dispatchEvent(new Event('change',{bubbles:true}))})
 expect(host.querySelectorAll('tbody tr')).toHaveLength(20)
 expect(host.querySelector('tbody tr td')?.textContent).toBe('1')
 expect(host.querySelector('nav')?.textContent).toContain('第 1 / 3 页')
 expect(new URL(request.mock.lastCall![0],'http://fixture').searchParams.has('cursor')).toBe(false)
})

it('shows matching account rows while a revisit revalidates',async()=>{
 request.mockResolvedValueOnce({items:[account],next_cursor:null})
 await act(async()=>root.render(<AdminUsers/>))
 await act(async()=>root.render(null))
 request.mockReturnValueOnce(new Promise(()=>{}))
 await act(async()=>root.render(<AdminUsers/>))
 expect(host.querySelector('tbody')?.textContent).toContain(account.name)
 expect(request).toHaveBeenCalledTimes(2)
})

it('keeps account rows when a refresh fails and reports the failure once through notifications',async()=>{
 request.mockResolvedValueOnce({items:[account],next_cursor:null})
   .mockRejectedValueOnce(new ApiError('账号服务连接失败',503))
 await act(async()=>root.render(<AdminUsers/>))
 await click('刷新')
 expect(host.querySelector('tbody')?.textContent).toContain(account.name)
 expect(host.querySelector('[role="alert"]')).toBeNull()
 expect(host.textContent).not.toContain('账号服务连接失败')
 expect(toast.error).toHaveBeenCalledExactlyOnceWith('读取列表失败',expect.objectContaining({description:'账号服务连接失败'}))
})

it('hides the previous successful empty state after a failed refresh',async()=>{
 request.mockResolvedValueOnce({items:[],next_cursor:null})
   .mockRejectedValueOnce(new ApiError('空列表刷新失败',503))
 await act(async()=>root.render(<AdminUsers/>))
 expect(host.textContent).toContain('暂无管理员账号')
 await click('刷新')
 expect(host.textContent).not.toContain('暂无管理员账号')
 expect(host.textContent).not.toContain('空列表刷新失败')
 expect(toast.error).toHaveBeenCalledTimes(1)
})
