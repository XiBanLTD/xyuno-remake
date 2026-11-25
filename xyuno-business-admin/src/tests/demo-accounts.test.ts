// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { demoAuth, demoDirectory, demoCredentials } from '../demo/admin-identity'
import { demoAccountsProduct, validateDemoToken } from '../demo/accounts'
import { demoDatabase, persistDemo } from '../demo/state'
import { rows, str, type Row } from '../live/api'

beforeEach(()=>{
  window.sessionStorage.clear()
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
  const row=product('accounts/create','POST',{name:'客户甲',email:'reader@example.test',password:'DemoPass123',is_beta:true,
    phone:'+8613800000000',xiaohongshu_id:'Reader_02',display_bio:'资料',display_avatar:'avatar-data'})
  const id=str(row.id)
  expect(product('accounts/'+id)).toMatchObject({phone:'+8613800000000',xiaohongshu_id:'reader_02',display:{name:'客户甲',bio:'资料',avatar:'avatar-data'},registration_source:'admin'})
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

test('刷新恢复仍有效的本地演示记录，退出后无法再次恢复',async()=>{
  const initial=await login()
  const restored=await demoAuth('me','POST')
  const token=str(restored.session_token)
  expect(token).not.toBe(initial)
  expect(validateDemoToken(demoDatabase(),token).id).toBe('root')
  expect(JSON.stringify(sessionStorage)).not.toContain(token)
  await demoAuth('logout','POST',token)
  expect(await demoAuth('me','POST')).toEqual({session_token:null})
})

test('已用数据大小按原始字节数跨页排序，仅计入同租户所属内容',async()=>{
  const token=await login(), db=demoDatabase()
  db.tables.accounts=['a','b','c'].map(id=>({id,tenant_id:'demo',product_status:'active'}))
  db.tables.publications=[
    {account_id:'a',tenant_id:'demo',size_bytes:'9007199254740993'},
    {account_id:'b',tenant_id:'demo',size_bytes:'9007199254740992'},
    {account_id:'c',tenant_id:'other',size_bytes:'9999999999999999'},
  ]
  db.tables.reviews=[]
  function read(sort:string,cursor:string) {
    const query=new URLSearchParams({sort,limit:'1',cursor})
    return rows(demoAccountsProduct({db,token,segments:['accounts'],query,method:'GET',body:{},operationKey:''})?.items)
  }
  expect(read('used_data_bytes:desc','')[0]).toMatchObject({id:'a',used_data_bytes:'9007199254740993'})
  expect(read('used_data_bytes:desc','1')[0]).toMatchObject({id:'b',used_data_bytes:'9007199254740992'})
  expect(read('used_data_bytes:asc','')[0]).toMatchObject({id:'c',used_data_bytes:'0'})
  const pageThree=demoAccountsProduct({db,token,segments:['accounts'],query:new URLSearchParams({sort:'used_data_bytes:desc',limit:'1',page:'3'}),method:'GET',body:{},operationKey:''})
  expect(pageThree).toMatchObject({page:3,total:3,items:[{id:'c'}]})
})

test('演示下发与重置绑定到客户，重放旧操作不能再签发，交付值不入存储', async()=>{
  const {demoProductRequest}=await import('../demo/product');
  const token=await login(), accountId='demo-account-1',path='product/accounts/'+accountId+'/sk';
  const binding=await demoProductRequest(token,path,'GET'), app=rows(binding.applications)[0];
  const firstId=crypto.randomUUID(),issue={action:'issue',app_id:app.id};
  const first=await demoProductRequest(token,path,'POST',issue,firstId);
  expect(first.account_id).toBe(accountId);
  expect((await demoProductRequest(token,path,'POST',issue,firstId)).issued_sk).toBe(first.issued_sk);
  const reset=await demoProductRequest(token,path,'POST',{action:'reset'},crypto.randomUUID());
  expect(reset.device_id).toBe(first.device_id);
  expect(reset.issued_sk).not.toBe(first.issued_sk);
  expect((await demoProductRequest(token,path,'GET')).key_id).toBe(reset.key_id);
  expect((await demoProductRequest(token,'product/accounts/demo-account-2/sk','GET')).state).toBe('unbound');
  await expect(demoProductRequest(token,path,'POST',issue,firstId)).rejects.toMatchObject({code:'sk_operation_superseded'});
  expect(JSON.stringify(demoDatabase())).not.toContain('DEMO-ONLY-');
})
test('本地用户列表读取演示客户数据，支持搜索、状态筛选、分页和详情，且不允许写入',async()=>{
  const token=await login(), db=demoDatabase()
  const ctx=(segments:string[],query='',method='GET'):Parameters<typeof demoAccountsProduct>[0]=>({token,segments,query:new URLSearchParams(query),method,body:{},operationKey:'',db})
  const all=demoAccountsProduct(ctx(['user-summaries']))!
  expect(rows(all.items).length).toBeGreaterThan(1)
  expect(rows(all.items)[0]).toMatchObject({sync_state:'synced',sync_error:null})
  const suspended=rows(demoAccountsProduct(ctx(['user-summaries'],'status=suspended'))!.items)
  expect(suspended.length).toBeGreaterThan(0)
  expect(suspended.every(row=>row.status==='suspended')).toBe(true)
  expect(rows(demoAccountsProduct(ctx(['user-summaries'],'q=山野'))!.items).map(row=>row.display_name)).toEqual(['山野'])
  expect(demoAccountsProduct(ctx(['user-summaries'],'limit=1'))!.next_cursor).toBe('1')
  const one=demoAccountsProduct(ctx(['user-summaries','demo-account-1']))!
  expect(one.detail).toMatchObject({id:'demo-account-1'})
  expect(()=>demoAccountsProduct(ctx(['user-summaries','missing']))).toThrow()
  expect(()=>demoAccountsProduct(ctx(['user-summaries'],'','POST'))).toThrow()
})
