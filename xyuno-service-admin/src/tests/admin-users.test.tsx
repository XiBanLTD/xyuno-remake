// @vitest-environment jsdom
import {act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {AdminUsers} from '../features/admin-users'
import {ApiError} from '../api/client'

const {request}=vi.hoisted(()=>({request:vi.fn()}))
const client={request}
vi.mock('../api/session',()=>({legacyAuth:false,useSession:()=>({platform:client,preview:false,bootstrap:{principal:{id:'root'}}})}))
vi.mock('@tanstack/react-router',()=>({Link:({children}:{children:string})=><a>{children}</a>}))
let root:Root,host:HTMLElement
const account={id:'dealer-a',name:'代理商 A',role:'dealer',disabled:false,username:'dealer.a',revision:7,password_enabled:false,token_enabled:true,last_login_at:null,phone_masked:null}
beforeEach(()=>{
 (globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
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

it('loads an administrator page by cursor, returns to the previous page and resets the cursor when the limit changes', async () => {
 const accounts=Array.from({length:45},(_,i)=>({...account,id:'dealer-'+(i+1), name:'管理员 '+(i+1)}))
 request.mockImplementation(async(path:string)=>{
   const params=new URL(path,'http://fixture').searchParams
   const offset=Number(params.get('cursor') || 0),limit=Number(params.get('limit'))
   return {items:accounts.slice(offset,offset+limit), total:accounts.length, next_cursor:offset+limit<accounts.length?String(offset+limit):null}
 })
 await act(async()=>root.render(<AdminUsers/>))
 expect(host.querySelectorAll('tbody tr')).toHaveLength(30)
 await click('下一页')
 expect(host.querySelectorAll('tbody tr')).toHaveLength(15)
 expect(host.querySelector('tbody tr td')?.textContent).toBe('31')
 expect(host.querySelector('nav')?.textContent).toContain('第 2 / 2 页')
 await click('上一页')
 expect(host.querySelectorAll('tbody tr')).toHaveLength(30)
 await click('下一页')
 const limit=host.querySelector<HTMLSelectElement>('nav select')!
 await act(async()=>{limit.value='20';limit.dispatchEvent(new Event('change',{bubbles:true}))})
 expect(host.querySelectorAll('tbody tr')).toHaveLength(20)
 expect(host.querySelector('tbody tr td')?.textContent).toBe('1')
 expect(host.querySelector('nav')?.textContent).toContain('第 1 / 3 页')
 expect(new URL(request.mock.lastCall![0],'http://fixture').searchParams.has('cursor')).toBe(false)
})
