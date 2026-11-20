// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import {beforeEach,afterEach,test,expect,vi} from 'vitest'
import { demoAuth,demoCredentials } from '../demo/admin-identity'
import { demoProductRequest } from '../demo/product'
import { rows, str } from '../live/api'

let token:string
beforeEach(async()=>{
  const data=new Map<string,string>()
  vi.stubGlobal('localStorage',{getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)})
  vi.stubGlobal('crypto',webcrypto)
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:(_key:string,fn:()=>unknown)=>fn()}})
  token=str((await demoAuth('login/password','POST','',{username:demoCredentials.username,password:demoCredentials.password})).session_token)
})
afterEach(()=>{vi.unstubAllGlobals();Reflect.deleteProperty(navigator,'locks')})
test('兑换码及商品同键重放不重复，不同内容冲突，商品可编辑上下架',async()=>{
  const request=demoProductRequest
  const code=await request(token,'product/cdk','POST',{amount:500,max_uses:1},'code-key')
  expect(await request(token,'product/cdk','POST',{amount:500,max_uses:1},'code-key')).toEqual(code)
  await expect(request(token,'product/cdk','POST',{amount:800,max_uses:1},'code-key')).rejects.toMatchObject({status:409})
  const body={kind:'credits',name:'旅行点数',price:100,enabled:true,config:{credits:100}}
  const item=await request(token,'product/catalog','POST',body,'create-key')
  expect(await request(token,'product/catalog','POST',body,'create-key')).toEqual(item)
  expect(rows((await request(token,'product/catalog','GET')).items).filter(r=>r.id===item.id)).toHaveLength(1)
  expect((await request(token,'product/catalog/'+item.id,'PATCH',{enabled:false})).enabled).toBe(false)
})
test('价格版本、工单权限和收益状态约束在演示中生效',async()=>{
  const request=demoProductRequest
  await expect(request(token,'product/prices','POST',{revision:0,model:'demo-chat'})).rejects.toMatchObject({status:409})
  await expect(request(token,'product/reviews/review-1/decision','POST',{status:'approved'})).rejects.toMatchObject({code:'work_order_required'})
  const path='product/earnings/earning-1/settle'
  expect((await request(token,path,'POST',{},'settle-1')).status).toBe('settled')
  expect((await request(token,path,'POST',{},'settle-1')).status).toBe('settled')
  await expect(request(token,path,'POST',{},'settle-2')).rejects.toMatchObject({status:409})
})
