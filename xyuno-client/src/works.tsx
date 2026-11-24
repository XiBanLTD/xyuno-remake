import { SelectControl } from '@xinyuzhou/admin-ui'
import { Checkbox } from '@/components/ui/checkbox'
import { useEffect, useState } from 'react'
import { PagePicker, DataTable, defaultTablePageSize, useColumnWidths, type TableSort, FilterField, ListPage, ListPageHeader } from '@xinyuzhou/admin-ui'
import { RightDrawer } from '@/components/shared/right-drawer'
import { GuardedDialog } from '@/components/shared/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { Content, Extra, DemoStore, Kind, Work } from './demo'

export const kindName = (value:Kind) => value==='character'?'角色':'故事'
type Props = {store:DemoStore; go:(page:string)=>void}
const empty=(kind:Kind):Content=>({title:'',summary:'',body:'',kind})
const draft=(w:Content):Content=>({title:w.title,summary:w.summary,body:w.body,kind:w.kind,extras:w.extras})

function Editor({work,kind,store,close}:{work?:Work;kind:Kind;store:DemoStore;close:()=>void}) {
  const initial=work?draft(work):empty(kind)
  const [form,set]=useState(initial)
  const [error,setError]=useState('')
  const [destination,leave]=useState<string>()
  const [busy,setBusy]=useState(false)
  const blank:Extra={tags:[],cover:'',opening:'',personality:'',scene:'',chapters:[],cast:[]}
  const fields=form.extras||blank
  const extras=(patch:Partial<Extra>)=>set(v=>({...v,extras:{...(v.extras||blank),...patch}}))
  const update=(name:'title'|'summary'|'body',value:string)=>set(v=>({...v,[name]:value}))
  const dirty=JSON.stringify({...initial,extras:{...blank,...initial.extras}})!==JSON.stringify({...form,extras:fields})
  useEffect(()=>{
    if(!dirty&&!busy)return
    const previous=location.href
    const guard=(event:HashChangeEvent)=>{
      event.stopImmediatePropagation()
      history.replaceState(null,'',previous)
      if(!busy)leave(event.newURL)
    }
    const unload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''}
    window.addEventListener('hashchange',guard,true);window.addEventListener('beforeunload',unload)
    return ()=>{window.removeEventListener('hashchange',guard,true);window.removeEventListener('beforeunload',unload)}
  },[dirty,busy])
  async function coverFile(file?:File){
    if(!file)return
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>768*1024){setError('请选择不超过 768 KB 的 JPG、PNG 或 WebP 图片。');return}
    setBusy(true);setError('')
    try{
      const url=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('图片读取失败。'));reader.onload=()=>resolve(String(reader.result));reader.readAsDataURL(file)})
      const image=new Image();image.src=url;await image.decode()
      extras({cover:url})
    }catch{setError('图片读取失败，请重新选择。')}finally{setBusy(false)}
  }
  function updateChapter(id:string,patch:{title?:string;body?:string}){
    extras({chapters:fields.chapters.map(c=>c.id===id?{...c,...patch}:c)})
  }
  return <><RightDrawer themeClassName="sm:max-w-3xl" busy={busy} title={(work?'编辑':'新建')+kindName(kind)} onClose={close} dirty={dirty} footer={<Button disabled={busy} onClick={()=>{try{store.save(form,work);close()}catch(e){setError((e as Error).message)}}}>保存草稿</Button>}>
    <div className="grid gap-5">{error&&<p role="alert" className="text-destructive">{error}</p>}
    <label className="admin-form-field"><span className="font-medium">作品名称</span><span className="admin-form-control grid gap-1.5"><Input autoFocus value={form.title} onChange={e=>update('title',e.target.value)} /></span></label>
    <label className="admin-form-field"><span className="font-medium">简介</span><span className="admin-form-control grid gap-1.5"><Textarea value={form.summary} onChange={e=>update('summary',e.target.value)} /></span></label>
    <label className="admin-form-field admin-form-field--stacked"><span className="font-medium">{kind==='story'?'故事正文':'角色设定'}</span><span className="admin-form-control grid gap-1.5"><Textarea className="min-h-48" value={form.body} onChange={e=>update('body',e.target.value)} /></span></label>
    <label className="admin-form-field"><span className="font-medium">标签</span><span className="admin-form-control grid gap-1.5"><Input value={fields.tags.join('，')} placeholder="用逗号分隔" onChange={e=>extras({tags:e.target.value.split(/[,，]/)})}/></span></label>
    <fieldset className="grid gap-2"><legend>作品封面</legend>
    {fields.cover&&<img src={fields.cover} alt="封面预览" className="h-24 rounded object-cover"/>}
    <div className="flex flex-wrap gap-2">{['train','changsheng','hogwarts'].map((v,i)=><Button variant="outline" key={v} onClick={()=>extras({cover:cover(v)})}>封面 {i+1}</Button>)}<Button variant="ghost" onClick={()=>extras({cover:''})}>移除封面</Button></div>
    <Input aria-label="上传作品封面" type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void coverFile(e.target.files?.[0])}/></fieldset>
    {kind==='character'?<>
      <label className="admin-form-field"><span className="font-medium">性格</span><span className="admin-form-control grid gap-1.5"><Input value={fields.personality} onChange={e=>extras({personality:e.target.value})}/></span></label>
      <label className="admin-form-field"><span className="font-medium">场景</span><span className="admin-form-control grid gap-1.5"><Textarea value={fields.scene} onChange={e=>extras({scene:e.target.value})}/></span></label>
      <label className="admin-form-field"><span className="font-medium">开场白</span><span className="admin-form-control grid gap-1.5"><Textarea value={fields.opening} onChange={e=>extras({opening:e.target.value})}/></span></label></>:
      <><fieldset className="grid gap-2"><legend>参演角色</legend>
      {!store.works.some(w=>w.kind==='character')&&<p className="text-sm text-muted-foreground">创建自己的角色后即可选用。</p>}
      {store.works.filter(w=>w.kind==='character').map(w=><label key={w.id}><Checkbox  checked={fields.cast.includes(w.id)} onCheckedChange={()=>extras({cast:fields.cast.includes(w.id)?fields.cast.filter(id=>id!==w.id):[...fields.cast,w.id]})}/> {w.title}</label>)}</fieldset>
      {fields.chapters.map((c,i)=><fieldset className="grid gap-2 rounded-md border p-3" key={c.id}><legend>第 {i+1} 章</legend>
        <label className="admin-form-field"><span className="font-medium">章节标题</span><span className="admin-form-control grid gap-1.5"><Input value={c.title} onChange={e=>updateChapter(c.id,{title:e.target.value})}/></span></label>
        <label className="admin-form-field"><span className="font-medium">章节正文</span><span className="admin-form-control grid gap-1.5"><Textarea value={c.body} onChange={e=>updateChapter(c.id,{body:e.target.value})}/></span></label>
        <div className="flex gap-2">{[-1,1].map(step=><Button key={step} variant="outline" disabled={!fields.chapters[i+step]} onClick={()=>{const list=fields.chapters.slice();[list[i],list[i+step]]=[list[i+step],list[i]];extras({chapters:list})}}>{step===-1?'上移':'下移'}</Button>)}<Button variant="ghost" onClick={()=>extras({chapters:fields.chapters.filter(row=>row.id!==c.id)})}>删除章节</Button></div></fieldset>)}
      <Button variant="outline" onClick={()=>extras({chapters:[...fields.chapters,{id:crypto.randomUUID(),title:'',body:''}]})}>添加章节</Button></>}
    </div>
  </RightDrawer>{destination&&<GuardedDialog title="放弃未保存的修改？" description="有未保存的修改，关闭后将放弃这些修改。" onClose={()=>leave(undefined)} footer={<><Button variant="outline" onClick={()=>leave(undefined)}>继续编辑</Button><Button onClick={()=>{close();requestAnimationFrame(()=>location.assign(destination))}}>放弃修改</Button></>}><span/></GuardedDialog>}</>
}
export function Studio({store,go}:Props) {
  const [editor,setEditor]=useState<{kind:Kind;work?:Work}>()
  const [confirm,setConfirm]=useState<{work:Work;action:'delete'|'review'}>()
  const [q,search]=useState('')
  const [kinds,setKinds]=useState<string[]>([]),[states,setStates]=useState<string[]>([]),[page,select]=useState(1)
  const [failure,fail]=useState('')
  const [note,notify]=useState('')
  const [sort, setSort] = useState<TableSort>(null)
  const sizing = useColumnWidths('xyuno:client:table-widths:v1:studio')
  if(!store.user)return <Guest go={go} title="我的创作" />
  const rows=store.works.filter(w=>w.title.includes(q)&&(!kinds.length||kinds.includes(w.kind))&&(!states.length||states.includes(w.state)))
  if (sort) {
    rows.sort((a,b) => a.title.localeCompare(b.title,'zh-CN',{numeric:true}) * (sort.direction === 'asc' ? 1 : -1) || a.id.localeCompare(b.id))
  }
  const pages=Math.max(1,Math.ceil(rows.length/defaultTablePageSize)),current=Math.min(page,pages)
  return <ListPage title="我的创作" actions={<>{(['character','story'] as const).map(k=><Button key={k} variant={k==='character'?'default':'outline'} onClick={()=>setEditor({kind:k})}>新建{kindName(k)}</Button>)}</>} filters={<div className="flex flex-wrap gap-2"><FilterField label="作品"><input value={q} onChange={e=>{search(e.target.value);select(1)}} placeholder="搜索作品名称" /></FilterField></div>}>
    {note&&<p role="status">{note}</p>}
    <DataTable sizing={sizing} sorting={{value:sort,onChange:next=>{setSort(next);select(1)}}} rows={rows.slice((current-1)*defaultTablePageSize,current*defaultTablePageSize)} rowOffset={(current-1)*defaultTablePageSize} rowKey={w=>w.id} empty={<p className="p-6 text-muted-foreground">尚无符合条件的作品。</p>} columns={[
      {id:'title',sortable:true,header:'作品名称',cell:w=>w.title},{id:'kind',filter:{options:[['character','角色'],['story','故事']],values:kinds,onChange:values=>{setKinds(values);select(1)}},header:'类型',cell:w=>kindName(w.kind)},
      {id:'state',filter:{options:[['草稿','草稿'],['待审核','待审核']],values:states,onChange:values=>{setStates(values);select(1)}},header:'状态',cell:w=>w.state},{id:'actions',header:'操作',fixed:true,cell:w=><>{w.state==='草稿'&&<Button size="sm" variant="ghost" onClick={()=>setEditor({work:w,kind:w.kind})}>编辑</Button>}<Button size="sm" variant="outline" onClick={()=>setConfirm({work:w,action:'review'})}>{w.state==='草稿'?'提交审核':'撤回送审'}</Button>{w.state==='草稿'&&<Button size="sm" variant="ghost" onClick={()=>setConfirm({work:w,action:'delete'})}>删除</Button>}</>},
    ]}/>
    <nav aria-label="作品分页" className="flex items-center justify-center gap-3"><Button variant="outline" disabled={current<=1} onClick={()=>select(current-1)}>上一页</Button><PagePicker page={current} totalPages={pages} onChange={select}/><Button variant="outline" disabled={current>=pages} onClick={()=>select(current+1)}>下一页</Button></nav>
    {editor&&<Editor {...editor} store={store} close={()=>setEditor(undefined)}/>}
    {confirm&&<GuardedDialog title={confirm.action==='delete'?'删除草稿':confirm.work.state==='草稿'?'提交审核':'撤回送审'} onClose={()=>{setConfirm(undefined);fail('')}} footer={<Button onClick={()=>{try{if(confirm.action==='delete')store.remove(confirm.work);else store.changeReview(confirm.work);notify('作品已更新。');setConfirm(undefined);fail('')}catch(e){fail((e as Error).message)}}}>确认</Button>}><p>{confirm.work.title}</p>{failure&&<p className="text-destructive" role="alert">{failure}</p>}</GuardedDialog>}
  </ListPage>
}
export function Guest({title,go}:{title:string;go:(p:string)=>void}) {
  return <section className="rounded-xl border bg-card p-7"><h1 className="text-2xl font-semibold">{title}</h1><p className="my-4 text-muted-foreground">登录演示账号后即可使用。</p><Button onClick={()=>go('login')}>去登录</Button></section>
}
export function Discover({store,go,page,id}:{page:string;id:string|null}&Props) {
  const [query,search]=useState(''),[kind,filter]=useState('all'),[order,sort]=useState('default'),[pageNo,select]=useState(1)
  const [tag,tagFilter]=useState('全部'),[note,notify]=useState('')
  const shelf=page==='shelf'
  const detail=page==='cardDetail'||page==='novelDetail'
  const source=store.publications
  const selected=source.find(w=>w.id===id && (page==='cardDetail'?w.kind==='character':w.kind==='story'))
  const tags=Array.from(new Set(source.map(w=>w.tag)))
  const rows=source.filter(w=>(!shelf||store.favorites.includes(w.id))&&(kind==='all'||w.kind===kind)&&(tag==='全部'||w.tag===tag)&&[w.title,w.summary,w.author].some(s=>s.includes(query)))
  if(order==='name')rows.sort((a,b)=>a.title.localeCompare(b.title,'zh'))
  const pages=Math.max(1,Math.ceil(rows.length/4)), current=Math.min(pageNo,pages)
  const requireAccount=(action:()=>void)=>{if(store.user)action();else{sessionStorage.setItem('xyuno-demo-return',location.hash.slice(1));go('login')}}
  if(shelf&&!store.user)return <Guest title="我的卡册" go={go}/>
  if(detail)return selected?<><ListPageHeader title={selected.title} description={selected.author+' · '+kindName(selected.kind)+' · '+selected.tag} actions={<Button variant="outline" onClick={()=>go('discover')}>返回发现</Button>}/>
    <article className="grid gap-6 overflow-hidden rounded-xl border bg-card md:grid-cols-2"><img className="aspect-[4/3] w-full object-cover" alt={selected.title+'封面'} src={cover(selected.cover)}/>
    <div className="grid content-center gap-5 p-5"><h2 className="text-xl font-semibold">作品简介</h2><p>{selected.summary}</p><p className="whitespace-pre-wrap text-muted-foreground">{selected.body}</p><div className="flex flex-wrap gap-2">
    <Button variant="outline" onClick={()=>requireAccount(()=>store.favorite(selected.id))}>{store.favorites.includes(selected.id)?'取消收藏':'收藏'}</Button>
    <Button onClick={()=>requireAccount(()=>{store.save({...draft(selected),extras:{cover:cover(selected.cover),tags:[selected.tag],opening:'',personality:'',scene:'',cast:[],chapters:[]}});go('myCreation')})}>复制到我的创作</Button></div></div></article></>:
    <section className="rounded-xl border bg-card p-6"><h1 className="text-xl font-semibold">演示库中没有这部作品</h1><p className="my-3 text-muted-foreground">此页面仅展示本机演示作品。</p><Button onClick={()=>go('discover')}>返回发现</Button></section>
  return <><ListPageHeader title={shelf?'我的卡册':'发现作品'}/>
    <div className="flex flex-wrap gap-2"><FilterField label="搜索"><input value={query} onChange={e=>{search(e.target.value);select(1)}} placeholder="名称、作者或简介"/></FilterField>
    <FilterField label="类型"><SelectControl value={kind} onValueChange={e=>{filter(e);select(1)}}><option value="all">全部</option><option value="character">角色</option><option value="story">故事</option></SelectControl></FilterField>
    <FilterField label="标签"><SelectControl value={tag} onValueChange={e=>{tagFilter(e);select(1)}}>{['全部',...tags].map(t=><option key={t}>{t}</option>)}</SelectControl></FilterField>
    <FilterField label="排序"><SelectControl value={order} onValueChange={e=>{sort(e);select(1)}}><option value="default">推荐顺序</option><option value="name">作品名称</option></SelectControl></FilterField></div>
    {note&&<p role="status">{note}</p>}
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{rows.slice((current-1)*4,current*4).map(w=><article className="overflow-hidden rounded-xl border bg-card text-card-foreground" key={w.id}>
    <button className="block w-full text-left" onClick={()=>go((w.kind==='story'?'novelDetail':'cardDetail')+'?id='+encodeURIComponent(w.id)+'&tab=public')}><img src={cover(w.cover)} alt="" className="aspect-video w-full object-cover"/><div className="grid gap-2 p-4"><p className="text-xs text-muted-foreground">{kindName(w.kind)} · {w.tag} · {w.author}</p><h2 className="text-lg font-semibold">{w.title}</h2><p className="text-sm">{w.summary}</p></div></button>
    <div className="px-4 pb-4"><Button size="sm" variant="outline" onClick={()=>requireAccount(()=>{store.favorite(w.id);notify(store.favorites.includes(w.id)?'已取消收藏。':'已收入卡册。')})}>{store.favorites.includes(w.id)?'取消收藏':'收藏'}</Button></div></article>)}</div>
    {!rows.length&&<p className="rounded-xl border p-6 text-muted-foreground">暂无符合条件的作品。</p>}
    <div className="flex items-center gap-3"><Button variant="outline" disabled={current<=1} onClick={()=>select(current-1)}>上一页</Button><PagePicker page={current} totalPages={pages} onChange={select}/><Button variant="outline" disabled={current>=pages} onClick={()=>select(current+1)}>下一页</Button></div></>
}
function cover(name:string){return import.meta.env.BASE_URL+'artwork/'+name+'/cover.webp'}
