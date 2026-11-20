// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { demoAuth, demoDirectory, demoCredentials } from '../demo/admin-identity'
import { demoAccountsProduct, validateDemoToken } from '../demo/accounts'
import { demoDatabase, persistDemo } from '../demo/state'
import { rows, str, type Row } from '../live/api'

beforeEach(()=>{
  const storage=new Map<string,string>()
  vi.stubGlobal('localStorage',{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)})
  vi.stubGlobal('crypto',webcrypto)
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:(_name:string, run:()=>unknown)=>run()}})
  vi.stubGlobal('fetch',()=>{throw Error('检测到非本地演示请求')})
})
afterEach(()=>{vi.unstubAllGlobals();Reflect.deleteProperty(navigator,'locks')})
async function login() {
  const r=await demoAuth('login/password','POST','',{username:demoCredentials.username,password:demoCredentials.password})
  return str(r.session_token)
}

test('管理员会话校验、资料版本、改密撤销和新账号资料隔离',async()=>{
  const token=await login(), other=await login()
  const root=await demoAuth('profile','GET',token)
  await demoAuth('profile','POST',token,{name:'本机运营',revision:root.revision})
  await expect(demoAuth('profile','POST',token,{name:'历史表单',revision:root.revision})).rejects.toMatchObject({status:409})
  const newPass='DemoOperator123!'
  const user=await demoDirectory(token,'',{username:'localoperator',name:'本机专员',password:newPass,request_id:crypto.randomUUID()})
  expect(JSON.stringify(demoDatabase())).not.toContain(newPass)
  expect(rows((await demoDirectory(token,'?status=enabled&reviewer_tenant=demo')).items).map(r=>r.id)).toEqual(['root','demo'])
  expect(rows((await demoDirectory(token,'?status=enabled&reviewer_tenant='+user.id)).items).map(r=>r.id)).toContain(user.id)
  const tenantToken=str((await demoAuth('login/password','POST','',{username:'localoperator',password:newPass})).session_token)
  expect(rows((await demoDirectory(tenantToken,'?')).items).map(r=>r.id)).toEqual([user.id])
  await expect(demoDirectory(tenantToken,'/root')).rejects.toMatchObject({status:404})
  const profile=await demoAuth('profile','GET',token)
  const rotated='DemoChanged123!'
  expect((await demoAuth('profile','POST',token,{revision:profile.revision,current_password:demoCredentials.password,new_password:rotated})).requires_login).toBe(true)
  expect(()=>validateDemoToken(demoDatabase(),other)).toThrow()
  await expect(login()).rejects.toMatchObject({status:401})
  const changed=await demoAuth('login/password','POST','',{username:'demo',password:rotated});expect(changed.session_token).toBeTruthy()
  expect(JSON.stringify(demoDatabase())).not.toContain(rotated)
})

test('演示短信挑战按用途和手机号区分，仅可消费一次，退出即撤销',async()=>{
  const sms=await demoAuth('sms/challenges','POST','',{purpose:'login',phone:demoCredentials.phone,request_id:crypto.randomUUID()})
  const input={challenge_id:sms.challenge_id,code:demoCredentials.code}
  const token=str((await demoAuth('login/sms','POST','',input)).session_token)
  expect(validateDemoToken(demoDatabase(),token).id).toBe('root')
  await expect(demoAuth('login/sms','POST','',input)).rejects.toMatchObject({status:401})
  const fresh={phone:'+8613800000000',revision:1,purpose:'bind-new',request_id:crypto.randomUUID()}
  const challenge=await demoDirectory(token,'/root/phone/challenges',fresh)
  await expect(demoAuth('login/sms','POST','',{challenge_id:challenge.challenge_id,code:demoCredentials.code})).rejects.toMatchObject({status:401})
  const old=await demoDirectory(token,'/root/phone/challenges',{...fresh,purpose:'bind-old',phone:demoCredentials.phone,request_id:crypto.randomUUID()})
  await demoDirectory(token,'/root/phone/confirm',{phone:fresh.phone,revision:1,challenge_id:challenge.challenge_id,code:demoCredentials.code,old_challenge_id:old.challenge_id,old_code:demoCredentials.code})
  expect(()=>validateDemoToken(demoDatabase(),token)).toThrow()
  const passwordToken=await login()
  await demoAuth('logout','POST',passwordToken);expect(()=>validateDemoToken(demoDatabase(),passwordToken)).toThrow()
})

test('客户账号和邀请码有本地生命周期，过期版本拒绝写入，注销旧账号保留记录',async()=>{
  const token=await login()
  function product(url:string,method='GET',body:Row={}) {
    const db=demoDatabase(), [path,q]=url.split('?')
    const result=demoAccountsProduct({db,token,segments:path.split('/'),query:new URLSearchParams(q),method,body,operationKey:''})
    if(!result) throw Error('未实现演示路径 '+url)
    persistDemo(db);return result
  }
  const row=product('accounts/create','POST',{name:'客户甲',email:'reader@example.test',password:'DemoPass123',is_beta:true})
  const id=str(row.id)
  expect(product('accounts?q=reader%40example.test').total).toBe(1)
  product('accounts/'+id,'PATCH',{display_name:'已修改',revision:row.revision})
  expect(()=>product('accounts/'+id,'PATCH',{display_name:'迟到修改',revision:row.revision})).toThrow()
  expect(product('accounts/batch-suspend','POST',{ids:[id,'missing'],reason:'演示'}).succeeded).toBe(1)
  product('accounts/'+id,'PATCH',{status:'active',expected_status:'suspended'})
  product('accounts/'+id,'DELETE',{expected_status:'active'})
  expect(product('accounts?q=reader%40example.test').total).toBe(0)
  expect(demoDatabase().tables.accounts.some(a=>a.id===id&&a.product_status==='deleted')).toBe(true)
  product('invite-policy/records','POST',{tenant_id:'demo',enabled:true,bind_reward:100,conversation_reward:200})
  const invites=rows(product('registration-invites','POST',{count:2,share_text:'欢迎内测',policy_tenant_id:'demo'}).items)
  expect(invites).toHaveLength(2);expect(product('registration-invites?policy_tenant_id=demo').total).toBe(2)
  const invite='registration-invites/'+invites[0].id
  const paused=product(invite,'PATCH',{revision:invites[0].revision,state:'paused'})
  expect(()=>product(invite,'DELETE',{revision:invites[0].revision})).toThrow()
  product(invite,'DELETE',{revision:paused.revision});expect(product(invite).state).toBe('deleted')
})
