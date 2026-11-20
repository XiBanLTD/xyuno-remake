import { ListPagination } from '@/components/shared/list-pagination'
import {displayChinaTime} from '@/lib/utils'
import {ClientLaunch} from './client-launch'
import {ModuleActions} from './module-actions'
import {Guide,ActivityDetail} from './inspection'
import {useEffect,useMemo,useState} from 'react'
import {Link} from '@tanstack/react-router'
import {RefreshCw,Search,Plus,AlertCircle} from 'lucide-react'
import {useSession} from '@/api/session'
import {ApiError,display,redact,type RecordValue} from '@/api/client'
import {statuses,type Module} from '@/app/modules'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {StatusBadge} from '@/components/shared/status-badge'
import { ListToolbar } from "@/components/shared/list-layout";
import { ListPage, ListPageHeader, DataTable, useTableColumns, listTable, type DataColumn } from "@xinyuzhou/admin-ui";
import {RightDrawer} from '@/components/shared/right-drawer'
import {AccessDialog} from './access-dialog'
const chinaDate=(date:unknown)=>{const t=Date.parse(String(date));return Number.isFinite(t)?new Date(t+8*3600000).toISOString().slice(0,10):''}
const selectClass='h-9 rounded-md border bg-background px-3 text-sm shadow-xs'
export function ModulePage({module:m}:{module:Module}){
 const {platform,control,preview,bootstrap}=useSession();const [data,setData]=useState<RecordValue|null>(null);const [error,setError]=useState<ApiError|null>(null);const [loading,setLoading]=useState(false);const [refresh,setRefresh]=useState(0);const [q,setQ]=useState(()=>new URLSearchParams(location.search).get('q')||'');const [status,setStatus]=useState('all');const [page,setPage]=useState(0);const [sort,setSort]=useState('');const [detail,setDetail]=useState<RecordValue|null>(null);const [action,setAction]=useState<{action:string;row?:RecordValue}|null>(null);const [store,setStore]=useState('platform');const [table,setTable]=useState('');const [tables,setTables]=useState<RecordValue[]>([]);const [readAt,setReadAt]=useState('')
 const [detailOpen,setDetailOpen]=useState(false)
 const [jobId,setJobId]=useState('');const [submittedJob,setSubmittedJob]=useState('')
 const [activity,setActivity]=useState<{kind:string;id:string}|null>(null)
 const [dbField,setDbField]=useState(''),[dbValue,setDbValue]=useState(''),[serverFilter,setServerFilter]=useState(''),[filterDraft,setFilterDraft]=useState('')
 const [appFilter,setAppFilter]=useState(()=>new URLSearchParams(location.search).get('app')||'')
 const tableSpec = tables.find(t => t.id === table)
 const dbFilters = (tableSpec?.filters ?? []) as string[]
 const [auditDay,setAuditDay]=useState(()=>new URLSearchParams(location.search).get('day')||'')
 const [attention,setAttention]=useState(()=>new URLSearchParams(location.search).get('queue')==='attention')
 const [costDay,setCostDay]=useState(()=>chinaDate(new Date()))
 const client=m.technical?control:platform
 const database = m.id === 'database'
 const controlLog = m.id === 'tasks' || m.id === 'actions'
 const serverPaged = database || controlLog
 const [pageSize, setPageSize] = useState(database ? 50 : 10)
 const offset = serverPaged ? page * pageSize : 0
 const remoteSize = serverPaged ? pageSize : 0
 useEffect(() => {
   setData(null); setError(null); setLoading(false)
   if (preview || !client || m.id === 'guide' || (m.id === 'sync' && !submittedJob)) return
   const params = new URLSearchParams()
   if (m.id === 'supplier-costs') params.set('day', costDay)
   if (m.id === 'sync') params.set('job_id', submittedJob)
   if (database) {
     params.set('store', store)
     if (table) {
       params.set('table', table); params.set('field', dbField); params.set('value', dbValue)
     }
   }
   if (controlLog) params.set(m.id === 'tasks' ? 'status' : 'action', serverFilter)
   if ((database && table) || controlLog) {
     params.set('offset', String(offset))
     params.set('limit', String(remoteSize))
   }
   const abort = new AbortController()
   setLoading(true)
   client.request(m.path + (params.size ? '?' + params : ''), undefined, abort.signal)
     .then(result => {
       if (abort.signal.aborted) return
       setData(result); setReadAt(new Date().toLocaleTimeString('zh-CN'))
       if (Array.isArray(result.tables)) setTables(result.tables as RecordValue[])
     })
     .catch(e => { if (!abort.signal.aborted) setError(e) })
     .finally(() => { if (!abort.signal.aborted) setLoading(false) })
   return () => abort.abort()
 }, [client,preview,m.id,m.path,refresh,costDay,store,table,submittedJob,dbField,dbValue,serverFilter,database,controlLog,offset,remoteSize])
 useEffect(()=>{if(m.id!=='sync'||(data?.job as RecordValue)?.state!=='running')return;const timer=setTimeout(()=>setRefresh(x=>x+1),1000);return()=>clearTimeout(timer)},[data,m.id])
 const rows=useMemo(()=>{if(!data)return [];if(m.id==='capabilities'){
 const items=(data.items??[]) as RecordValue[]
 return [...items,...Object.entries(data.defaults??{}).filter(([k])=>!items.some(r=>r.capability_id===k&&!r.tenant_id&&!r.app_id&&!r.configuration_id)).map(([capability_id,state])=>({capability_id,state,enabled:state==='enabled'}))] as RecordValue[]
 };const raw=m.id==='sync'&&data.job?[data.job]:m.id==='database'?data.items:data[m.collection]??data.items;return Array.isArray(raw)?raw.filter(v=>v&&typeof v==='object') as RecordValue[]:[]},[data,m.collection,m.id])
 const filtered=useMemo(()=>{const source=serverPaged ? rows.slice(0, pageSize) : rows; const result=source.filter(r=>(!auditDay||chinaDate(r.created_at)===auditDay)&&(!attention||(m.id==='licenses'?r.binding_matches===false:m.id==='upstream'?['pending','failed','uncertain'].includes(String(r.sync_state)):r.status==='uncertain'))&&(m.id!=='devices'||!appFilter||r.app_id===appFilter)&&JSON.stringify(redact(r)).toLowerCase().includes(q.toLowerCase())&&(status==='all'||display(r.alert??r.task_status??r.status??r.sync_state??r.sync_status??r.disabled)===status));if(sort)result.sort((a,b)=>display(a[sort]).localeCompare(display(b[sort]),'zh-CN',{numeric:true}));return result},[rows,q,status,sort,appFilter,m.id,attention,auditDay,serverPaged,pageSize])
 const total = !data ? undefined : serverPaged
   ? typeof data.total === 'number' ? data.total : undefined
   : filtered.length
 const currentPage = !serverPaged && total !== undefined
   ? Math.min(page, Math.max(0, Math.ceil(total / pageSize) - 1)) : page
 const visible = serverPaged ? filtered : filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
 const hasNext = database ? !!table && (rows.length > pageSize || !!data?.has_more)
   : controlLog ? !!data?.next_cursor : (currentPage + 1) * pageSize < filtered.length
 const dbColumns = (data?.id === table && data?.store === store ? data.columns : tableSpec?.columns) as string[] | undefined
 const columns = database ? (dbColumns ?? []).map(key => [key, key] as const) : m.columns
 const isRoot=preview||bootstrap?.principal.role==='superadmin';const create=m.id==='dealers'?isRoot?'create_dealer':null:m.id==='applications'?'create_application':m.id==='devices'?'create_device':null
 const rowActions=(row:RecordValue)=>m.id==='dealers'?[['set_plan','调整权益'],...(isRoot&&row.id!=='root'?[['rotate_login','轮换口令'],['disable_dealer',row.disabled?'启用账号':'停用账号']]:[])]:m.id==='applications'?[['configure_application','编辑'],['delete_application','删除']]:m.id==='devices'?[['configure_device','编辑绑定'],['reveal_device_key','查看 SK'],['delete_device_key','删除 SK']]:[]
 const refreshButton = <Button variant="outline" disabled={preview||loading} onClick={()=>setRefresh(x=>x+1)}><RefreshCw size={15} className={loading?'animate-spin':''}/>刷新</Button>;
 function openDetail(row: RecordValue) {
   const kind = m.id === 'dealers' ? 'account' : m.id === 'devices' ? 'device' : database ? String(data?.detail || '') : ''
   if (kind) {
     setActivity({ kind: kind === 'account' ? 'account' : 'device', id: String(kind === 'device_key' ? row.device_id : row.id) })
   } else {
     setDetail(row); setDetailOpen(true)
   }
 }
 const tableColumns: DataColumn<RecordValue>[] = columns.map(([key, label]) => ({
   id: key, label: database ? '字段 ' + key : label,
   header: <button className="whitespace-nowrap py-3" onClick={() => { setSort(key); setPage(0) }}>
     {label}{m.id === 'audit' && key === 'created_at' ? '（北京时间）' : ''}{sort === key ? ' ↑' : ''}
   </button>,
   cell: row => {
     if (['freshness','alert','status','state','sync_status','task_status','biz_status','sync_state','role','disabled','enabled','binding_matches'].includes(key))
       return <StatusBadge value={row[key]} field={key} inTable />
     if (key === 'plan') return `${display((row.plan as RecordValue)?.max_apps)} 个应用 · 并发 ${display((row.plan as RecordValue)?.concurrency)}`
     if (m.id === 'audit' && key === 'created_at') return displayChinaTime(row[key])
     return display((redact(row) as RecordValue)[key])
   },
 }))
 if (columns.length) tableColumns.push({
   id: 'row-actions', header: '操作', fixed: true, headerClassName: 'text-right', cellClassName: 'text-right',
   cell: row => <>
     <Button size="sm" variant="ghost" onClick={() => openDetail(row)}>详情</Button>
     <ModuleActions id={m.id} row={row} data={data} onSaved={() => setRefresh(x => x + 1)} />
     {m.id === 'applications' && <>
       <Link to="/$module" params={{module:'devices'}} search={{app:String(row.id)}}>下属 SK</Link>
       <Button variant="ghost" size="sm" disabled={!!row.disabled}
         onClick={() => setAction({ action:'create_device', row:{app_id:row.id,dealer_id:row.dealer_id} })}>创建 SK</Button>
     </>}
     {m.id === 'devices' && <ClientLaunch device={String(row.id)} />}
     {rowActions(row).map(([action,label]) => <Button key={action} size="sm" variant="ghost" className={action.startsWith('delete_') ? 'text-destructive' : undefined}
       disabled={(action==='delete_application'&&Number(row.device_count)>0) ||
         (action==='set_plan'&&!isRoot&&!(row.plan as RecordValue)?.concurrency_editable)}
       onClick={() => setAction({action,row})}>{label}</Button>)}
   </>,
 })
 const tableId = database ? [m.id, store, table].join(':') : m.id
 const columnPrefs = useTableColumns('service', tableId, tableColumns)
 if (m.id === 'guide') return <>
   <ListPageHeader description={m.description} actions={refreshButton} />
   <Guide refresh={refresh} />
 </>
 let tableState
 if (loading) {
   tableState = <div className="space-y-4 p-6" aria-live="polite">
     {[0,1,2,3].map(i => <div key={i} className="h-9 animate-pulse rounded bg-muted" />)}
     <p className="text-sm text-muted-foreground">正在读取管理服务…</p>
   </div>
 } else if (error) {
   const title = error.status === 503 ? '当前服务尚未开放此能力' : error.status === 403 ? '当前身份无权访问' : '暂时无法加载'
   tableState = <Empty title={title} text={error.message} error />
 } else if (preview) {
   tableState = <Empty title="登录后查看真实数据" text="当前为页面布局预览。这里没有示例业务记录，也不会请求或修改管理数据。" />
 } else if (database && !table) {
   tableState = <Empty title="选择一个数据表开始检查" text="可选数据表由服务端白名单提供，字段与分页继续遵循原管理接口。" />
 } else if (!filtered.length) {
   const hasFilters = !!q || status !== 'all' || !!appFilter || !!auditDay || attention
   const emptyText = m.id === 'sync' && !submittedJob ? '输入任务编号后查询原任务。' : '当前服务已返回空列表。'
   tableState = <Empty title={hasFilters ? '没有符合条件的记录' : '暂无记录'}
     text={hasFilters ? '尝试调整搜索、所属应用、日期或状态筛选。' : emptyText} />
 }
 return <><ListPage description={m.description}
   actions={<>
     <ModuleActions id={m.id} data={data} onSaved={() => setRefresh(x => x + 1)} />
     {create && <Button disabled={preview} onClick={() => setAction({action:create})}>
       <Plus size={16} />{m.id === 'dealers' ? '新建代理商' : m.id === 'applications' ? '新建应用' : '新建 SK'}
     </Button>}
   </>}
   filters={<>
 {auditDay&&<div className="text-sm">{auditDay} · 北京时间 <Button size="sm" variant="link" onClick={()=>{setAuditDay('');setPage(0)}}>查看全部日期</Button></div>}
 {attention&&<div className="text-sm">仅显示工作台待处理记录 <Button size="sm" variant="link" onClick={()=>{setAttention(false);setPage(0)}}>查看全部</Button></div>}
 {m.note&&!['voices','upstream'].includes(m.id)&&<div className="rounded-lg border bg-muted/30 px-4 py-3 text-sm leading-6 text-muted-foreground">{m.note}</div>}
 {['tasks','actions'].includes(m.id)&&<form className="flex gap-2" onSubmit={e=>{e.preventDefault();setServerFilter(filterDraft);setPage(0)}}>{m.id==='tasks'?<select aria-label="任务状态" className={selectClass} value={filterDraft} onChange={e=>setFilterDraft(e.target.value)}>{['','queued','running','completed','failed','cancelled','unknown','expired'].map(s=><option key={s} value={s}>{statuses[s]||s||'全部任务状态'}</option>)}</select>:<Input aria-label="动作或能力" placeholder="动作或能力，例如 conversation.turn" value={filterDraft} onChange={e=>setFilterDraft(e.target.value)} className="max-w-md"/>}<Button variant="outline" disabled={preview}>查询</Button></form>}
 {m.id==='devices'&&<label className="flex items-center gap-2 text-sm">所属应用<select className={selectClass} value={appFilter} onChange={e=>{setAppFilter(e.target.value);setPage(0)}}><option value="">全部应用</option>{appFilter && data && !((data.applications??[]) as RecordValue[]).some(a=>String(a.id)===appFilter) && <option value={appFilter}>该应用不在当前可见范围</option>}{((data?.applications??[]) as RecordValue[]).map(a=><option key={String(a.id)} value={String(a.id)}>{display(a.name)}</option>)}</select></label>}
 {m.id==='supplier-costs'&&<label className="flex items-center gap-2 text-sm">成本账期（北京时间）<Input className="w-44" type="date" value={costDay} onChange={e=>{if(e.target.value){setCostDay(e.target.value);setPage(0)}}}/></label>}
 {m.id==='sync'&&<form className="flex gap-2" onSubmit={e=>{e.preventDefault();setSubmittedJob(jobId.trim());setRefresh(x=>x+1)}}><Input aria-label="同步任务编号" placeholder="输入保存 APP 后返回的同步任务 ID" value={jobId} onChange={e=>setJobId(e.target.value)} className="max-w-md"/><Button disabled={preview||loading||!jobId.trim()}>查询任务</Button></form>}
 {m.id==='database'&&<div className="flex flex-wrap gap-3"><label className="flex items-center gap-2 text-sm">数据来源<select aria-label="数据来源" className={selectClass} value={store} disabled={preview} onChange={e=>{setStore(e.target.value);setTable('');setTables([]);setDbField('');setDbValue('');setPage(0)}}><option value="platform">平台业务库</option><option value="upstream">上游快照库</option></select></label><label className="flex items-center gap-2 text-sm">数据表<select aria-label="数据表" className={selectClass} value={table} disabled={preview||!tables.length} onChange={e=>{setTable(e.target.value);setDbField('');setDbValue('');setPage(0)}}><option value="">选择白名单数据表</option>{tables.map(t=><option key={display(t.id)} value={display(t.id)}>{display(t.name??t.id)}</option>)}</select></label></div>}
 {m.id==='database'&&table&&<form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();setDbValue(filterDraft);setPage(0)}}><select aria-label="筛选字段" className={selectClass} value={dbField} onChange={e=>{setDbField(e.target.value);setPage(0);setDbValue('');setFilterDraft('')}}><option value="">选择筛选字段</option>{dbFilters.map(k=><option key={k}>{k}</option>)}</select><Input aria-label="包含内容" value={filterDraft} onChange={e=>setFilterDraft(e.target.value)} className="max-w-xs" maxLength={200}/><Button disabled={!dbField}>筛选此表</Button></form>}
 <ListToolbar refresh={refreshButton} editor={columns.length > 0 && columnPrefs.editor}>
   <div className="relative w-full sm:w-72"><Search className="absolute top-2.5 left-3 size-4 text-muted-foreground"/><Input aria-label="搜索记录" placeholder="搜索当前已加载记录…" className="pl-9" value={q} onChange={e=>{setQ(e.target.value);setPage(0)}}/></div>
   <select aria-label="筛选状态" className={selectClass} value={status} onChange={e=>{setStatus(e.target.value);setPage(0)}}><option value="all">全部状态</option>{[...new Set(rows.map(r=>display(r.alert??r.task_status??r.status??r.sync_state??r.sync_status??r.disabled)))].filter(s=>s!=='—').map(s=><option key={s} value={s}>{statuses[s]||s}</option>)}</select>
   <span className="text-xs text-muted-foreground">{data?`${filtered.length} 条匹配 · ${rows.length} 条已加载`:'尚未加载'}</span>
 </ListToolbar>
   </>}
   pagination={<ListPagination page={currentPage + 1} pageSize={pageSize} total={total}
   totalLabel={data?.complete === false ? '已加载' : serverPaged ? '查询共' : '共'}
   hasNext={hasNext} busy={loading}
   summary={readAt && data ? `最近读取 ${readAt}${data.complete === false ? ' · 目录尚不完整' : ''}` : undefined}
   onPageSize={size => { setPageSize(size); setPage(0) }}
   previous={() => setPage(currentPage - 1)} next={() => setPage(currentPage + 1)} />}>
   {tableState ? <div className={listTable}>{tableState}</div> :
     <DataTable columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={currentPage * pageSize} rows={visible} rowKey={(row,index) => display(row.id ?? row.code ?? row.sn ?? index)} />}
 </ListPage>
 {activity&&<ActivityDetail {...activity} onClose={()=>setActivity(null)}/>}
 {detail&&<RightDrawer open={detailOpen} title={m.title+" · 记录详情"} description="仅展示脱敏数据；密钥须通过专用查看操作获取。" onClose={()=>setDetailOpen(false)}><dl className="dialog-fields">{Object.entries(redact(detail) as RecordValue).map(([k,v])=><div key={k} ><dt className="break-words text-sm text-muted-foreground">{m.columns.find(([key])=>key===k)?.[1]??k}</dt><dd className="break-all whitespace-pre-wrap text-sm">{display(v)}</dd></div>)}</dl></RightDrawer>}
 {action&&<AccessDialog action={action.action} row={action.row} onClose={()=>setAction(null)} onSaved={()=>setRefresh(x=>x+1)}/>}
 </>
}
function Empty({title,text,error=false}:{title:string;text:string;error?:boolean}){return <div className="flex min-h-64 flex-col items-center justify-center px-6 py-12 text-center" role={error?'alert':undefined}><div className="mb-4 flex size-12 items-center justify-center rounded-xl border bg-muted/30"><AlertCircle className="size-5 text-muted-foreground"/></div><h3 className="text-sm font-medium">{title}</h3><p className="mt-2 max-w-lg text-sm leading-6 text-muted-foreground">{text}</p></div>}
