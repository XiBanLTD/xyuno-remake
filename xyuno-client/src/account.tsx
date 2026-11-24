import { SelectControl } from '@xinyuzhou/admin-ui'
import { Checkbox } from '@/components/ui/checkbox'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { GuardedDialog } from '@/components/shared/dialog'
import { RightDrawer } from '@/components/shared/right-drawer'
import type { DemoStore } from './demo'

type AccountProps = { page: string; go: (page: string) => void; store: DemoStore }
type User = NonNullable<DemoStore['user']>
type Persona = User['personas'][number]
type Fact = User['profileFacts'][number]
type Panel = 'editProfile' | 'avatarCrop' | 'masks' | 'internalProfile' | 'settings'
const panels: Record<Panel, string> = {
  editProfile: '编辑资料', avatarCrop: '设置头像', masks: '身份面具',
  internalProfile: '用户画像', settings: '偏好设置',
}
const legalText = {
  用户协议: '本地演示可用于体验创作、发现及个人资料功能。请使用虚构的资料和专用演示口令。',
  隐私政策: '演示账号、资料和作品保存在当前浏览器。验证码仅显示在当前页面，不发送邮件。清除演示数据会移除本机记录。',
}
type Legal = keyof typeof legalText

function Field({label, children}: {label: string; children: ReactNode}) {
  return <label className="admin-form-field font-medium"><span>{label}</span><span className="admin-form-control grid gap-1.5">{children}</span></label>
}
function Problem({text}: {text: string}) {
  return text ? <p role="alert" className="text-sm text-destructive">{text}</p> : null
}
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

function AuthForm({page, store, go}: AccountProps) {
  const register = page === 'register', forgot = page === 'forgot'
  const title = register ? '创建账号' : forgot ? '找回密码' : '登录'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')
  const [mode, setMode] = useState<'invite'|'xhs'>('invite')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<{email: string; code: string; expires: number} | null>(null)
  const [legal, setLegal] = useState<Legal|null>(null)
  const [read, setRead] = useState<Legal[]>([])
  const [accepted, setAccepted] = useState(false)
  const [adult, setAdult] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const address = email.trim().toLowerCase()
  const validEmail = () => register ? /^[a-z0-9._-]+@qq\.com$/i.test(address) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)

  function generateCode() {
    if (!validEmail()) {
      setError(register ? '请输入有效的 QQ 邮箱。' : '请输入有效邮箱。')
      return
    }
    const value = String(1000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000)
    setChallenge({email: address, code: value, expires: Date.now() + 300_000})
    setCode('')
    setError('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!forgot && (!accepted || !adult)) {
      setError('请阅读并同意用户协议和隐私政策，确认已年满 18 周岁。'); return
    }
    if (register || forgot) {
      if (!validEmail()) { setError(register ? '注册需要 QQ 邮箱。' : '请输入有效邮箱。'); return }
      if (!challenge || challenge.email !== address || challenge.expires <= Date.now() || code !== challenge.code) {
        setError('请输入当前邮箱有效的演示验证码。'); return
      }
      if (password !== confirm) { setError('两次输入的密码不一致。'); return }
      if (register) {
        if (mode === 'invite' ? invite.trim() !== 'XYUNO' : !/^[a-zA-Z0-9_-]{6,15}$/.test(invite.trim())) {
          setError(mode === 'invite' ? '请输入演示邀请码 XYUNO。' : '请输入 6–15 位小红书号。'); return
        }
      }
    }
    setBusy(true)
    try {
      if (forgot) { await store.resetPassword(address, password); setDone(true) }
      else {
        if (register) {
          await store.register(address, password, name.trim())
          go('profile')
        } else {
          await store.login(address, password)
          const target = sessionStorage.getItem('xyuno-demo-return')
          sessionStorage.removeItem('xyuno-demo-return')
          go(target || 'discover')
        }
      }
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  return <Card className="mx-auto w-full max-w-md">
    <CardHeader><CardTitle className="text-2xl">{title}</CardTitle><CardDescription>本机演示账号，请使用专用演示口令。</CardDescription></CardHeader>
    <CardContent>{done ? <div className="space-y-4"><p role="status">密码已重设，可以使用新密码登录。</p><Button onClick={() => go('login')}>返回登录</Button></div> :
      <form onSubmit={submit} className="admin-form grid gap-4">
        <fieldset disabled={busy} className="grid gap-4">
          <Field label={register ? 'QQ 邮箱' : '邮箱'}><Input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)}/></Field>
          {(register || forgot) && <>
            <Field label="邮箱验证码"><Input inputMode="numeric" autoComplete="one-time-code" maxLength={4} required value={code} onChange={e => setCode(e.target.value)}/></Field>
            <div className="flex flex-wrap items-center gap-2"><Button variant="outline" size="sm" type="button" onClick={generateCode}>{challenge ? '重新生成验证码' : '获取演示验证码'}</Button>
              {challenge?.email === address && <span role="status" className="text-sm text-muted-foreground">演示验证码 {challenge.code}（5 分钟有效）</span>}
            </div>
          </>}
          {register && <Field label="昵称"><Input required maxLength={40} value={name} onChange={e => setName(e.target.value)}/></Field>}
          <Field label={forgot ? '新密码' : '密码'}><Input type="password" autoComplete={register || forgot ? 'new-password' : 'current-password'} required minLength={register || forgot ? 8 : 1} maxLength={128} value={password} onChange={e => setPassword(e.target.value)}/></Field>
          {(register || forgot) && <Field label="确认密码"><Input type="password" autoComplete="new-password" required value={confirm} onChange={e => setConfirm(e.target.value)}/></Field>}
          {register && <>
            <Field label="注册方式"><SelectControl aria-label="注册方式" className="h-9 rounded-md border bg-background px-3" value={mode} onValueChange={e => {setMode(e as typeof mode); setInvite('')}}>
              <option value="invite">内测邀请码</option><option value="xhs">小红书号</option></SelectControl></Field>
            <Field label={mode === 'invite' ? '内测邀请码' : '小红书号'}><Input required placeholder={mode === 'invite' ? '演示邀请码 XYUNO' : '6–15 位'} value={invite} onChange={e => setInvite(e.target.value)}/></Field>
          </>}
          {!forgot && <>
            <div className="flex flex-wrap gap-2">{(Object.keys(legalText) as Legal[]).map(doc => <Button key={doc} type="button" size="sm" variant="link" onClick={() => setLegal(doc)}>{doc}{read.includes(doc) ? '（已读）' : ''}</Button>)}</div>
            <label className="admin-form-field"><span>同意用户协议和隐私政策</span><span className="admin-form-control flex min-h-9 items-center"><Checkbox  disabled={read.length !== 2} checked={accepted} onCheckedChange={e => setAccepted((e === true))}/></span></label>
            <label className="admin-form-field"><span>我已年满 18 周岁</span><span className="admin-form-control flex min-h-9 items-center"><Checkbox  checked={adult} onCheckedChange={e => setAdult((e === true))}/></span></label>
          </>}
          <Problem text={error}/>
          <Button type="submit">{busy ? '处理中…' : register ? '注册' : forgot ? '重设密码' : '登录'}</Button>
          <div className="flex flex-wrap items-center justify-between">{register || forgot ? <Button type="button" variant="link" onClick={() => go('login')}>返回登录</Button> :
            <><Button type="button" variant="link" onClick={() => go('register')}>注册账号</Button><Button type="button" variant="link" onClick={() => go('forgot')}>忘记密码</Button></>}</div>
          {!register && !forgot && <Button type="button" variant="outline" onClick={() => {setEmail('demo@example.com'); setPassword('Demo123456'); setError('')}}>填入演示账号</Button>}
        </fieldset>
      </form>}
    </CardContent>
    {legal && <GuardedDialog title={legal + '（演示）'} onClose={() => setLegal(null)} footer={<Button onClick={() => {setRead(previous => previous.includes(legal) ? previous : [...previous, legal]); setLegal(null)}}>已阅读</Button>}><p className="text-sm">{legalText[legal]}</p></GuardedDialog>}
  </Card>
}

function ProfileDrawer({panel, user, store, close}: {panel: Panel; user: User; store: DemoStore; close: () => void}) {
  const [name, setName] = useState(user.name), [bio, setBio] = useState(user.bio)
  const [personas, setPersonas] = useState<Persona[]>(user.personas)
  const [initialFacts] = useState<Fact[]>(() => user.profileFacts.map((fact: Fact | string, index) =>
    typeof fact === 'string' ? {id: 'legacy-' + index, text: fact, status: 'confirmed'} : fact))
  const [facts, setFacts] = useState(initialFacts)
  const [preferences, setPreferences] = useState(user.preferences)
  const [avatar, setAvatar] = useState(user.avatar), [source, setSource] = useState<HTMLImageElement|null>(null)
  const [zoom, setZoom] = useState(1), [horizontal, setHorizontal] = useState(.5), [vertical, setVertical] = useState(.5)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const dirty = panel === 'editProfile' ? name.trim() !== user.name || bio.trim() !== user.bio :
    panel === 'masks' ? JSON.stringify(personas) !== JSON.stringify(user.personas) :
    panel === 'internalProfile' ? JSON.stringify(facts) !== JSON.stringify(initialFacts)
      || !!preferences.extractProfile !== !!user.preferences.extractProfile || preferences.allowProfile !== user.preferences.allowProfile :
    panel === 'settings' ? preferences.theme !== user.preferences.theme :
    avatar !== user.avatar
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!source || !canvas.current) return
    const ctx = canvas.current.getContext('2d')
    if (!ctx) {setError('当前浏览器无法处理图片。'); return}
    const size = Math.min(source.naturalWidth, source.naturalHeight) / zoom
    ctx.clearRect(0, 0, 256, 256)
    ctx.drawImage(source, (source.naturalWidth-size)*horizontal, (source.naturalHeight-size)*vertical, size, size, 0, 0, 256, 256)
    setAvatar(canvas.current.toDataURL('image/webp', .85))
  }, [source, zoom, horizontal, vertical])

  async function selectImage(file?: File) {
    if (!file) return
    setError('')
    if (!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      setError('请选择 8 MB 以内的 JPEG、PNG、WebP 或 GIF 图片。'); return
    }
    const url = URL.createObjectURL(file)
    setBusy(true)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      setZoom(1); setHorizontal(.5); setVertical(.5); setSource(img)
    } catch { setError('图片读取失败，请重新选择。') }
    finally { URL.revokeObjectURL(url); setBusy(false) }
  }
  function changePersona(id: string, patch: Partial<Persona>) {
    setPersonas(items => items.map(item => item.id === id ? {...item, ...patch} : item))
  }
  function changeFact(id: string, patch: Partial<Fact>) {
    setFacts(items => items.map(item => item.id === id ? {...item, ...patch} : item))
  }
  function save() {
    setError('')
    try {
      switch (panel) {
        case 'editProfile':
          if (!name.trim()) throw Error('请填写昵称。')
          store.updateUser({name: name.trim(), bio: bio.trim()}); break
        case 'masks':
          if (personas.some(p => !p.name.trim())) throw Error('请为每个身份面具填写名称。')
          store.updateUser({personas}); break
        case 'internalProfile':
          if (facts.some(f => !f.text.trim())) throw Error('请填写画像条目或移除空白条目。')
          store.updateUser({profileFacts: facts, preferences}); break
        case 'settings': store.updateUser({preferences}); break
        case 'avatarCrop': store.updateUser({avatar}); break
      }
      close()
    } catch (e) { setError(errorText(e)) }
  }
  return <RightDrawer title={panels[panel]} onClose={close} dirty={dirty} busy={busy} footer={<Button disabled={!dirty || busy} onClick={save}>保存</Button>}>
    <div className="grid gap-5">
      {panel === 'editProfile' && <><Field label="昵称"><Input maxLength={40} value={name} onChange={e => setName(e.target.value)}/></Field>
        <Field label="个人简介"><Textarea maxLength={500} value={bio} onChange={e => setBio(e.target.value)}/></Field></>}
      {panel === 'avatarCrop' && <>
        {source ? <canvas ref={canvas} className="mx-auto size-40 rounded-full border" width={256} height={256} aria-label="头像裁切预览"/> :
          <div className="mx-auto"><Avatar name={user.name} src={avatar}/></div>}
        <Field label="选择头像图片"><Input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={busy} onChange={e => {void selectImage(e.target.files?.[0]); e.target.value=''}}/></Field>
        {source && <>
          <Field label="缩放"><input type="range" min="1" max="3" step=".05" value={zoom} onChange={e => setZoom(Number(e.target.value))}/></Field>
          <Field label="水平位置"><input type="range" min="0" max="1" step=".01" value={horizontal} onChange={e => setHorizontal(Number(e.target.value))}/></Field>
          <Field label="垂直位置"><input type="range" min="0" max="1" step=".01" value={vertical} onChange={e => setVertical(Number(e.target.value))}/></Field>
        </>}
        {avatar && <Button variant="outline" disabled={busy} onClick={() => {setSource(null); setAvatar('')}}>移除头像</Button>}
      </>}
      {panel === 'masks' && <>{personas.length === 0 && <p className="text-sm text-muted-foreground">还没有身份面具。</p>}
        {personas.map((p, i) => <div key={p.id} className="grid gap-3 rounded-lg border p-4">
          <Field label={'面具名称 ' + (i+1)}><Input value={p.name} maxLength={60} onChange={e => changePersona(p.id, {name:e.target.value})}/></Field>
          <Field label={'身份描述 ' + (i+1)}><Textarea value={p.description} maxLength={1000} onChange={e => changePersona(p.id,{description:e.target.value})}/></Field>
          <Button variant="outline" size="sm" onClick={() => setPersonas(items => items.filter(item => item.id !== p.id))}>移除此面具</Button>
        </div>)}
        <Button variant="outline" onClick={() => setPersonas(items => [...items,{id:crypto.randomUUID(),name:'',description:''}])}>添加面具</Button></>}
      {panel === 'internalProfile' && <>
        <label className="admin-form-field"><span>允许整理画像候选</span><span className="admin-form-control flex min-h-9 items-center"><Checkbox  checked={!!preferences.extractProfile} onCheckedChange={e => setPreferences({...preferences,extractProfile:(e === true)})}/></span></label>
        <label className="admin-form-field"><span>在对话中使用已确认画像</span><span className="admin-form-control flex min-h-9 items-center"><Checkbox  checked={preferences.allowProfile} onCheckedChange={e => setPreferences({...preferences,allowProfile:(e === true)})}/></span></label>
        {!facts.length && <p className="text-sm text-muted-foreground">还没有画像条目。</p>}
        {facts.map((fact,i) => <div key={fact.id} className="grid gap-2 rounded-lg border p-4">
          <span className="text-xs text-muted-foreground">{{pending:'待确认',confirmed:'已确认',disabled:'已停用'}[fact.status]}</span>
          <Field label={'画像条目 ' + (i+1)}><Textarea maxLength={1000} value={fact.text} onChange={e => changeFact(fact.id,{text:e.target.value})}/></Field>
          <div className="flex flex-wrap gap-2">
            {fact.status !== 'confirmed' && <Button variant="outline" size="sm" onClick={() => changeFact(fact.id,{status:'confirmed'})}>确认使用</Button>}
            {fact.status !== 'disabled' && <Button variant="outline" size="sm" onClick={() => changeFact(fact.id,{status:'disabled'})}>停用</Button>}
            <Button variant="outline" size="sm" onClick={() => setFacts(items => items.filter(item => item.id !== fact.id))}>移除此条</Button>
          </div></div>)}
        <Button variant="outline" onClick={() => setFacts(items => [...items, {id:crypto.randomUUID(),text:'',status:'confirmed'}])}>添加画像条目</Button></>}
      {panel === 'settings' && <><Field label="界面主题"><SelectControl aria-label="界面主题" className="h-9 rounded-md border bg-background px-3" value={preferences.theme} onValueChange={e => setPreferences({...preferences,theme:e})}>
        <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></SelectControl></Field></>}
      <Problem text={error}/>
    </div>
  </RightDrawer>
}

function Avatar({src, name}: {src: string; name: string}) {
  return src ? <img src={src} alt="个人头像" className="size-16 rounded-full border object-cover"/> :
    <div aria-label="默认头像" className="grid size-16 place-items-center rounded-full bg-secondary text-xl font-semibold">{Array.from(name)[0]}</div>
}

export function AccountPage({page, go, store}: AccountProps) {
  const [logoutOpen, setLogoutOpen] = useState(false)
  const user = store.user
  if (['login','register','forgot'].includes(page)) return <AuthForm key={page} page={page} go={go} store={store}/>
  if (!user) return <Card><CardHeader><CardTitle>个人中心</CardTitle><CardDescription>登录后查看个人资料与偏好。</CardDescription></CardHeader><CardContent><Button onClick={() => go('login')}>登录</Button></CardContent></Card>
  const panel = Object.hasOwn(panels,page) ? page as Panel : null
  return <section className="mx-auto grid w-full max-w-3xl gap-5">
    <Card><CardHeader><CardTitle className="text-2xl">个人中心</CardTitle></CardHeader>
      <CardContent className="flex flex-wrap items-center gap-4"><Avatar src={user.avatar} name={user.name}/>
        <div className="min-w-0"><h2 className="break-words text-lg font-semibold">{user.name}</h2><p className="break-all text-sm text-muted-foreground">{user.email}</p>
          {user.bio && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{user.bio}</p>}</div>
      </CardContent></Card>
    <Card><CardHeader><CardTitle>资料与偏好</CardTitle></CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-2">{(Object.keys(panels) as Panel[]).map(key =>
        <Button key={key} variant="outline" className="justify-start" onClick={() => go(key)}>{panels[key]}</Button>)}</CardContent></Card>
    <div><Button variant="outline" onClick={() => setLogoutOpen(true)}>退出账号</Button></div>
    {panel && <ProfileDrawer key={user.id + panel} panel={panel} store={store} user={user} close={() => go('profile')}/>}
    {logoutOpen && <GuardedDialog title="退出当前账号？" description="本机已保存的资料和作品会保留。" onClose={() => setLogoutOpen(false)}
      footer={<Button onClick={() => {setLogoutOpen(false); store.logout(); go('login')}}>退出登录</Button>}><span/></GuardedDialog>}
  </section>
}
