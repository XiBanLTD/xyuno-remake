// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import {beforeEach,afterEach,test,expect,vi} from 'vitest'
import { demoAuth,demoCredentials } from './fixtures/demo/admin-identity'
import { demoProductRequest } from './fixtures/demo/product'
import { rows, str } from '../live/infra/api'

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

test('账号积分：原账本、待配置申请不入账，审核后精确发放，驳回及回执隔离',async()=>{
  const request=demoProductRequest, id='demo-account-1', path='product/accounts/'+id+'/credit-grants';
  const key=crypto.randomUUID(),body={amount:'1.000001',reason:'演示补发'};
  expect(await request(token,path+'/'+key,'GET')).toEqual({found:false});
  const grant=await request(token,path,'POST',body,key);
  expect(grant).toMatchObject({account_id:id,operation_id:key,amount_microcredits:1000001,work_order_state:"unconfigured"});
  expect(await request(token,path,'POST',body,key)).toEqual(grant);
  expect(await request(token,path+'/'+key,'GET')).toEqual({found:true,result:grant});
  await expect(request(token,path,'POST',{...body,reason:'改原因'},key)).rejects.toMatchObject({status:409});
  const wallet=await request(token,'product/billing?account_id='+id,'GET');
  expect(wallet).toMatchObject({can_grant:true,wallet:{balance:9997200},ledger:{total:1}});
  const order='product/work-orders/'+grant.work_order_id;
  const approve={conclusion:'approved',reason:'',revision:1};
  await expect(request(token,order+'/decide','POST',approve,crypto.randomUUID())).rejects.toMatchObject({status:409});
  const flow=await request(token,'product/workflows','POST',{source:'credit_grant',domain:'credit_grant',config:{
    name:'积分审核',reviewers:['root'],actions:['grant_credit'],checks:[],reasons:[]}},crypto.randomUUID());
  await request(token,'product/workflows/'+flow.id+'/publish','POST',{revision:1},crypto.randomUUID());
  expect(await request(token,path+'/'+key,'GET')).toMatchObject({found:true,result:{work_order_state:'assigned'}});
  expect(await request(token,order,'GET')).toMatchObject({evidence:{applicant_id:'root',account_id:id,amount_microcredits:1000001}});
  const decision=crypto.randomUUID(),payload={...approve,revision:2};
  const completed=await request(token,order+'/decide','POST',payload,decision);
  expect(completed).toMatchObject({state:'completed',result:{wallet:{balance:10997201},reviewer_id:'root',applicant_id:'root'}});
  expect(await request(token,order+'/decide','POST',payload,decision)).toEqual(completed);
  expect(await request(token,'product/billing?account_id='+id,'GET')).toMatchObject({wallet:{balance:10997201},ledger:{total:2}});
  expect(await request(token,path,'POST',body,key)).toMatchObject({work_order_id:grant.work_order_id,work_order_state:'completed'});
  const other='demo-account-2', otherPath='product/accounts/'+other;
  expect(await request(token,otherPath+'/credit-grants/'+key,'GET')).toEqual({found:false});
  await expect(request(token,'product/billing?account_id='+other,'GET')).rejects.toMatchObject({code:'billing_unavailable'});
  await request(token,otherPath+'/sk','POST',{action:'issue',app_id:'demo-app-demo'},crypto.randomUUID());
  expect(await request(token,'product/billing?account_id='+other,'GET')).toMatchObject({can_grant:true,wallet:{balance:0},ledger:{total:0},executions:{total:0}});
  const another=await request(token,otherPath+'/credit-grants','POST',body,crypto.randomUUID());
  const rejected=await request(token,'product/work-orders/'+another.work_order_id+'/decide','POST',{revision:1,conclusion:'rejected',reason:'申请信息不符'},crypto.randomUUID());
  expect(rejected).toMatchObject({state:'completed',conclusion:'rejected'});
  expect(await request(token,'product/billing?account_id='+other,'GET')).toMatchObject({wallet:{balance:0},ledger:{total:0}});
});

test('积分申请人没有指派时不能自审，已指派的审批在执行时复核账号状态',async()=>{
  const request=demoProductRequest, customer='product/accounts/demo-account-1', apply=customer+'/credit-grants';
  const config={name:'积分专审',reviewers:['demo'],actions:['grant_credit'],checks:[],reasons:[]};
  const flow=await request(token,'product/workflows','POST',{domain:'credit_grant',source:'credit_grant',config},crypto.randomUUID());
  await request(token,'product/workflows/'+flow.id+'/publish','POST',{revision:1},crypto.randomUUID());
  const receipt=await request(token,apply,'POST',{amount:'0.000001',reason:'精度核对'},crypto.randomUUID());
  const route='product/work-orders/'+receipt.work_order_id;
  await expect(request(token,route+'/decide','POST',{revision:1,conclusion:'approved'},crypto.randomUUID())).rejects.toMatchObject({status:409});
  await request(token,route+'/assign','POST',{revision:1,assignee:'root',reason:'转交审核'},crypto.randomUUID());
  await request(token,customer,'PATCH',{status:'suspended',reason:'停用'},crypto.randomUUID());
  expect(await request(token,route+'/decide','POST',{revision:2,conclusion:'approved'},crypto.randomUUID())).toMatchObject({state:'failed',conclusion:'approved',result:null});
  expect(await request(token,'product/billing?account_id=demo-account-1','GET')).toMatchObject({wallet:{balance:9997200},ledger:{total:1}});
  await request(token,customer,'PATCH',{status:'active'},crypto.randomUUID());
  expect(await request(token,route+'/reconcile','POST',{revision:3},crypto.randomUUID())).toMatchObject({state:'completed',result:{wallet:{balance:9997201}}});
});
