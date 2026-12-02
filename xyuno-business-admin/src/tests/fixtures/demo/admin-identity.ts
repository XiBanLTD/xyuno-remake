import { str, type Row } from '../../../live/infra/api'
import { demoDatabase, persistDemo, page, DemoFailure, type DemoDb } from './state'

export const demoCredentials = {username:'demo', password:'DemoAdmin123!', token:'demo-root-token', phone:'+8613900000000', code:'246810'}
const issued = new Map<string, string>()
// This points only to a local demo record. Live admin credentials never go into browser storage.
const demoSessionKey = 'xyuno:business-admin:demo-session-id:v1'
const now = () => new Date().toISOString()
const phoneMask = (number: string) => number ? number.replace(/(\d{3})\d{4}(\d{4})$/, '$1****$2') : ''
const fail = (message: string, status: number): never => { throw new DemoFailure(message, status) }
async function fingerprint(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('xyuno-business-demo\n' + value))
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
}
function admins(db: DemoDb) {
  return db.tables.adminUsers ??= [{id:'root',role:'superadmin',tenant_id:null,name:'演示管理员',username:'demo',
    email:'operator@example.test',phone:demoCredentials.phone,phone_masked:phoneMask(demoCredentials.phone),phone_verified:true,
    password_enabled:true,token_enabled:true,disabled:false,revision:1,avatar:''},
    {id:'demo',role:'dealer',tenant_id:'demo',name:'演示审核员',username:'reviewer',disabled:false,revision:1,
      phone_verified:false,password_enabled:false,token_enabled:false}]
}
function publicProfile(row: Row): Row {
  const {password_digest: _digest, create_id: _request, ...profile} = row
  return profile
}
function directoryEntry(row: Row): Row {
  const { phone: _phone, email: _email, avatar: _avatar, ...entry } = publicProfile(row)
  return entry
}
function sessionFor(db: DemoDb, token: string) {
  const id = issued.get(token)
  const session = db.tables.adminSessions?.find(s => s.id === id)
  if (!session || Number(session.expires) <= Date.now()) return fail('演示会话已失效，请重新登录。',401)
  const user = admins(db).find(a => a.id === session.account_id && !a.disabled)
  if (!user) return fail('演示账号已停用。',401)
  return {session,user}
}
export function validateDemoToken(db: DemoDb, token: string): Row {
  return publicProfile(sessionFor(db,token).user)
}
function revoke(db: DemoDb, user: Row) {
  db.tables.adminSessions = (db.tables.adminSessions || []).filter(s => s.account_id !== user.id)
}
function conflict(row: Row, body: Row) {
  if (row.revision !== body.revision) fail('资料已更新，请重新读取。',409)
}
function setPhone(user: Row, number: string, verified: boolean) {
  Object.assign(user,{phone:number, phone_masked:phoneMask(number),phone_verified:verified && !!number})
}
function validatePassword(value: string) {
  if (value.length < 12 || new TextEncoder().encode(value).length > 256) fail('管理员密码须至少 12 位，最多 256 字节。',400)
}
function recordChallenge(db: DemoDb, body: Row, actorId: string, target: string, sessionId = '') {
  if (!/^\+861[3-9]\d{9}$/.test(str(body.phone))) return fail('手机号格式不正确。',400)
  const records = db.tables.smsChallenges ??= []
  const existing = records.find(r => r.actor === actorId && r.request_id === body.request_id)
  if (existing && (existing.phone !== body.phone || existing.purpose !== body.purpose || existing.target !== target || existing.session_id !== sessionId)) fail('请求编号已用于另一项操作。',409)
  const challenge = existing || {id:crypto.randomUUID(), actor:actorId, target,session_id:sessionId,purpose:body.purpose,phone:body.phone,
    request_id:body.request_id,expires:Date.now()+300_000,used:false,revision:body.revision}
  if (!existing) records.push(challenge)
  return {challenge_id:challenge.id,retry_after:30,delivery:'sent'}
}
function checkChallenge(db: DemoDb, id: unknown, code: unknown, purpose: string, actor: string, target: string, sessionId = '') {
  const challenge = db.tables.smsChallenges?.find(r => r.id === id && r.purpose === purpose && r.actor === actor && r.target === target && r.session_id === sessionId)
  if (!challenge || challenge.used || Number(challenge.expires)<=Date.now() || code !== demoCredentials.code) return fail('演示验证码无效或已过期。',401)
  return challenge
}
async function passwordMatches(user: Row, value: string) {
  if (user.password_digest) return user.password_digest === await fingerprint(value)
  return user.id === 'root' && value === demoCredentials.password
}
async function authCommand(path: string, method: string, token = '', body: Row = {}): Promise<Row> {
  const db = demoDatabase()
  if (path === 'me' && method === 'POST') {
    const id = sessionStorage.getItem(demoSessionKey)
    const session = db.tables.adminSessions?.find(row => row.id === id)
    if (!session || Number(session.expires) <= Date.now() || !admins(db).some(user => user.id === session.account_id && !user.disabled)) {
      sessionStorage.removeItem(demoSessionKey)
      return {session_token:null}
    }
    const secret = 'demo-session-' + crypto.randomUUID()
    issued.set(secret, str(session.id))
    return {session_token:secret, demo_session_id:session.id, expires_at:new Date(Number(session.expires)).toISOString()}
  }
  if (path === 'config' && method === 'GET') return {methods:{password:true,token:true,sms:true}}
  if (path === 'sms/challenges' && method === 'POST' && body.purpose === 'login') {
    const result = recordChallenge(db,body,'',''); persistDemo(db); return result
  }
  if (path.startsWith('login/') && method === 'POST') {
    const way = path.slice(6)
    let user: Row | undefined
    if (way === 'password') {
      user = admins(db).find(a => body.phone ? a.phone_verified && a.phone === body.phone : a.username === str(body.username).trim().toLowerCase())
      if (user && !await passwordMatches(user,str(body.password))) user = undefined
    } else if (way === 'token' && body.token === demoCredentials.token) user = admins(db).find(a => a.id === 'root')
    else if (way === 'sms') {
      const challenge = checkChallenge(db,body.challenge_id,body.code,'login','','')
      user = admins(db).find(a => a.phone_verified && a.phone === challenge.phone)
      challenge.used = true
    }
    if (!user || user.disabled) return fail('演示账号或凭据无效。',401)
    const id = crypto.randomUUID(), secret = 'demo-session-' + crypto.randomUUID(), expires = Date.now()+8*3600_000
    const sessions = db.tables.adminSessions ??= []
    db.tables.adminSessions = sessions.filter(s => Number(s.expires)>Date.now())
    db.tables.adminSessions.push({id,account_id:user.id,way,expires,reauth_until:Date.now()+5*60_000,credential_verified:way!=='sms'})
    user.last_login_at = now()
    persistDemo(db); issued.set(secret,id); sessionStorage.setItem(demoSessionKey,id)
    return {session_token:secret,demo_session_id:id,expires_at:new Date(expires).toISOString(),login_method:way,principal:publicProfile(user)}
  }
  const {session,user} = sessionFor(db,token)
  if (path === 'me' && method === 'GET') return {principal:publicProfile(user),profile:publicProfile(user),login_method:session.way}
  if (path === 'logout' && method === 'POST') {
    db.tables.adminSessions = db.tables.adminSessions.filter(s => s.id !== session.id); persistDemo(db); issued.delete(token)
    if (sessionStorage.getItem(demoSessionKey) === session.id) sessionStorage.removeItem(demoSessionKey)
    return {}
  }
  if (path === 'reauth' && method === 'POST') {
    if (!(user.id === 'root' && body.token === demoCredentials.token) && !await passwordMatches(user,str(body.password))) return fail('管理员凭据无效。',401)
    session.reauth_until = Date.now()+5*60_000; session.credential_verified=true; persistDemo(db); return {verified:true}
  }
  if (path !== 'profile') return fail('此管理认证操作没有演示实现。',404)
  if (method === 'GET') return publicProfile(user)
  conflict(user,body)
  if (body.new_password) {
    if (!(user.id === 'root' && body.current_token === demoCredentials.token) && !await passwordMatches(user,str(body.current_password))) return fail('当前凭据无效。',403)
    validatePassword(str(body.new_password)); user.password_digest = await fingerprint(str(body.new_password)); revoke(db,user)
  } else if (['phone','username'].some(field => field in body) && Number(session.reauth_until) < Date.now()) return fail('修改敏感资料需要重新认证。',403)
  if (body.username && admins(db).some(a => a.id !== user.id && a.username === str(body.username).toLowerCase())) return fail('用户名已被使用。',409)
  if ('phone' in body && body.phone !== user.phone && !body.new_password && !session.credential_verified) return fail('请使用密码或管理 Token 重新认证后修改手机号。',403)
  if (body.phone && admins(db).some(a => a.id !== user.id && a.phone === body.phone)) return fail('手机号已被使用。',409)
  for (const field of ['name','username','email','avatar']) if (field in body) user[field] = field === 'username' ? str(body[field]).toLowerCase() : body[field]
  if ('phone' in body && body.phone !== user.phone) {
    setPhone(user,str(body.phone),true)
    db.tables.adminSessions=db.tables.adminSessions.filter(s=>s.account_id!==user.id||s.id===session.id)
  }
  user.revision = Number(user.revision)+1; persistDemo(db)
  return {...publicProfile(user),requires_login:!!body.new_password}
}

async function directoryCommand(token: string, path: string, body?: Row): Promise<Row> {
  const db = demoDatabase()
  const {user:actor,session} = sessionFor(db,token)
  const root = actor.role === 'superadmin'
  const [route, search] = path.split('?')
  const [id, section, action, lookup] = route.split('/').filter(Boolean)
  const query = new URLSearchParams(search)
  if (!id && !body) {
    const q = (query.get('q')||'').toLowerCase()
    const statuses = (query.get('statuses') || query.get('status') || '').split(',').filter(Boolean)
    const roles = (query.get('roles') || '').split(',').filter(Boolean)
    const methods = (query.get('methods') || '').split(',').filter(Boolean)
    const reviewer = query.has('reviewer_tenant')
    const matches = (a:Row) => reviewer
      ? str(a.name).toLowerCase().includes(q) || [a.id,a.username].some(v=>str(v).toLowerCase().startsWith(q))
      : [a.id,a.username,a.name].some(v=>str(v).toLowerCase().includes(q))
    const results = admins(db).filter(a => (root || a.id === actor.id) && matches(a) &&
      (!query.get('reviewer_tenant') || a.role==='superadmin' || a.tenant_id===query.get('reviewer_tenant')) &&
      (!statuses.length || statuses.includes(a.disabled ? 'disabled' : 'enabled')) &&
      (!roles.length || roles.includes(str(a.role))) &&
      (!methods.length || methods.some(method => ({password:a.password_enabled,token:a.token_enabled,sms:a.phone_verified,
        none:!a.password_enabled && !a.token_enabled && !a.phone_verified})[method])))
    const sort = query.get('sort')
    if (sort) {
      const [field,direction] = sort.split(':')
      if (!/^(id|name|username|role|disabled|last_login_at):(asc|desc)$/.test(sort)) return fail('排序字段或方向无效。',400)
      results.sort((a,b) => {
        const x = a[field], y = b[field]
        const primary = x == null || y == null ? Number(x == null) - Number(y == null)
          : str(x).localeCompare(str(y),'zh-CN') * (direction === 'asc' ? 1 : -1)
        return primary || str(a.id).localeCompare(str(b.id))
      })
    }
    if (query.has('page')) {
      const target = Number(query.get('page')), offset = (target - 1) * Number(query.get('limit') || 20);
      if (!Number.isSafeInteger(target) || target < 1 || !Number.isSafeInteger(offset) || query.get('cursor')) return fail('页码无效或与游标冲突。',400);
      query.set('cursor',String(offset));
    }
    return {...page(results.map(directoryEntry),query),can_create:root}
  }
  if (!id && body) {
    if (!root) return fail('无权创建演示管理员。',403)
    if (Number(session.reauth_until)<Date.now()) return fail('创建管理员需要重新认证。',403)
    const request = str(body.request_id), key = 'dealer_'+request.replaceAll('-',''), username = str(body.username).trim().toLowerCase(), name = str(body.name).trim()
    if (!name || !username || !request) return fail('请填写管理员名称与用户名。',400)
    validatePassword(str(body.password))
    const digest = await fingerprint(str(body.password))
    const existing = admins(db).find(a => a.id === key)
    if (existing) {
      if (existing.username !== username || existing.name !== name || existing.password_digest !== digest) return fail('创建请求与原操作不一致。',409)
      return publicProfile(existing)
    }
    if (admins(db).some(a => a.username === username)) return fail('用户名已被使用。',409)
    const account = {id:key,username,name,role:'dealer',tenant_id:key,revision:1,disabled:false,password_enabled:true,password_digest:digest,phone_verified:false,created_at:now()}
    admins(db).unshift(account); persistDemo(db); return publicProfile(account)
  }
  const item = admins(db).find(a => a.id === id && (root || a.id === actor.id))
  if (!item) return fail('管理员不存在或无权访问。',404)
  if (!section && !body) return directoryEntry(item)
  if (section === 'phone' && action === 'confirm' && lookup && !body) {
    const c = db.tables.smsChallenges?.find(c=>c.id===lookup && c.target===id && c.actor===actor.id)
    if (!c) return fail('未找到绑定请求。',404)
    return {bound:!!c.bound,expired:Number(c.expires)<=Date.now()}
  }
  if (section !== 'phone' || !body) return fail('此账号操作没有演示实现。',404)
  if (Number(session.reauth_until)<Date.now()) return fail('请重新认证后再操作。',403)
  conflict(item,body)
  if (action === 'challenges') {
    if (!['bind-new','bind-old'].includes(str(body.purpose)) || (body.purpose==='bind-old' && item.phone!==body.phone)) return fail('绑定用途或原手机号不正确。',400)
    if (body.purpose==='bind-new' && admins(db).some(a=>a.phone_verified && a.phone===body.phone)) return fail('该手机号已绑定管理员。',409)
    const result = recordChallenge(db,body,str(actor.id),id,str(session.id)); persistDemo(db); return result
  }
  if (action !== 'confirm') return fail('此账号操作没有演示实现。',404)
  const next = checkChallenge(db,body.challenge_id,body.code,'bind-new',str(actor.id),id,str(session.id))
  if (next.phone !== body.phone || next.revision !== item.revision) return fail('绑定请求已变化。',409)
  if (item.phone_verified) {
    const old = checkChallenge(db,body.old_challenge_id,body.old_code,'bind-old',str(actor.id),id,str(session.id))
    if (old.phone !== item.phone || old.revision!==item.revision) return fail('原手机号已变化。',409)
    old.used=true
  }
  if (admins(db).some(a=>a.id!==id && a.phone===next.phone)) return fail('手机号已被使用。',409)
  next.bound=true; next.used=true; setPhone(item,str(next.phone),true); item.revision=Number(item.revision)+1
  revoke(db,item); persistDemo(db); return publicProfile(item)
}

export function demoAuth(path: string, method: string, token = '', body: Row = {}) {
  return navigator.locks.request('xyuno-business-demo-product', () => authCommand(path,method,token,body))
}
export function demoDirectory(token: string, path: string, body?: Row) {
  return navigator.locks.request('xyuno-business-demo-product', () => directoryCommand(token,path,body))
}
