import { createRoot } from 'react-dom/client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { GuardedDialog } from '@/components/shared/dialog'
import { AccountPage } from './account'
import { Studio, Discover } from './works'
import { useDemo } from './demo'
import './style.css'

const navigation=[['discover','发现'],['myCreation','我的创作'],['shelf','我的卡册'],['profile','个人中心']] as const
const accountPages=new Set(['login','register','forgot','profile','editProfile','avatarCrop','masks','internalProfile','settings'])
function subscribe(fn:()=>void){window.addEventListener('hashchange',fn);return ()=>window.removeEventListener('hashchange',fn)}
function go(page:string) {location.hash=page}
function App() {
  const store=useDemo()
  const hash=useSyncExternalStore(subscribe,()=>location.hash.slice(1))
  const [page='discover',search='']=(hash||'discover').split('?')
  const id=new URLSearchParams(search).get('id')
  const [confirm,setConfirm]=useState(false)
  const theme=store.user?.preferences.theme??'system'
  useEffect(()=>{
    const media=matchMedia('(prefers-color-scheme: dark)')
    const change=()=>document.documentElement.classList.toggle('dark',theme==='dark'||theme==='system'&&media.matches)
    change();media.addEventListener('change',change);return ()=>media.removeEventListener('change',change)
  },[theme])
  const selected=accountPages.has(page)?'profile':['novelDetail','cardDetail'].includes(page)?'discover':page
  return <><header className="border-b bg-card"><div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
    <a className="flex items-center gap-2 text-xl font-semibold tracking-tight" href="#discover"><span className="brand-mark" aria-hidden="true"/>芯宇宙</a>
    <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">本机演示</span>
    <div className="ms-auto flex items-center gap-2"><Button variant="outline" size="sm" onClick={()=>go(store.user?'profile':'login')}>{store.user?.name||'登录'}</Button><Button size="sm" variant="ghost" onClick={()=>setConfirm(true)}>重置演示</Button></div>
    <nav aria-label="主导航" className="flex w-full gap-2 border-t pt-3 sm:w-auto sm:border-0 sm:pt-0">{navigation.map(([route,label])=><a key={route} className="nav-item" aria-current={selected===route?'page':undefined} href={'#'+route}>{label}</a>)}</nav>
  </div></header>
  <main key={page+':'+(store.user?.id||'guest')} className="mx-auto grid max-w-6xl gap-5 px-4 py-6 sm:px-6 sm:py-9">
    {page==='myCreation'?<Studio store={store} go={go}/>:accountPages.has(page)?<AccountPage page={page} store={store} go={next=>{
      const target=sessionStorage.getItem('xyuno-demo-return')
      if(page==='login'&&next==='profile'&&target){sessionStorage.removeItem('xyuno-demo-return');go(target)}else go(next)
    }}/>:['discover','shelf','novelDetail','cardDetail'].includes(page)?<Discover page={page} id={id} store={store} go={go}/>:<section><h1>未找到页面</h1><a href="#discover">返回发现</a></section>}
  </main>
  {confirm&&<GuardedDialog title="重置本机演示？" description="所有演示账号、个人资料、草稿和收藏将恢复到初始状态。" onClose={()=>setConfirm(false)} footer={<Button onClick={()=>{store.reset();sessionStorage.removeItem('xyuno-demo-return');setConfirm(false);go('discover')}}>确认重置</Button>}><span/></GuardedDialog>}</>
}
createRoot(document.getElementById('root')!).render(<App/>)
