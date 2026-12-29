import { toast } from "sonner";
import { useClientList } from "@/api/list-read";
import { useTableColumns } from "@/lib/table-columns";
import { SelectControl } from '@xinyuzhou/admin-ui'
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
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
import {Badge} from '@/components/ui/badge'
import { ListToolbar } from "@/components/shared/list-layout";
import { ListLoading, ListState } from "@/components/shared/list-state";
import { defaultTablePageSize, FilterField, ListTruncatedNotice, ProviderIcon, ListPage, ListPageHeader, DataTable, listTable, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import {RightDrawer} from '@/components/shared/right-drawer'
import {AccessDialog} from './access-dialog'
import {AccessPicker} from './access-picker'
const recordOrder = new Intl.Collator('zh-CN', { numeric: true })
const moneyFields = new Set(['threshold','balance','billed','difference','estimate'])
// PostgreSQL returns the decimal amounts as text. Comparing digits keeps their full precision.
function compareAmount(a: string, b: string) {
 const [ai, af = ''] = a.split('.'), [bi, bf = ''] = b.split('.')
 const scale = Math.max(af.length,bf.length)
 const x = BigInt(ai + af.padEnd(scale,'0')), y = BigInt(bi + bf.padEnd(scale,'0'))
 return x < y ? -1 : x > y ? 1 : 0
}
const chinaDate=(date:unknown)=>{const t=Date.parse(String(date));return Number.isFinite(t)?new Date(t+8*3600000).toISOString().slice(0,10):''}
const facetFields: Record<string, string[]> = {
 dealers: ['role','disabled'], applications: ['disabled'], devices: ['disabled'], upstream: ['sync_state'],
 licenses: ['status','biz_status','binding_matches'], voices: ['shared','can_delete'], providers: ['enabled'],
 models: ['enabled'], capabilities: ['state','enabled'], procurement: ['vendor','unit'],
 'supplier-costs': ['unit','freshness','alert'], tasks: ['kind','task_status'], actions: ['status'],
}
const controlOptions: Record<string, string[]> = {
 task_status: ['queued','running','completed','failed','cancelled','expired','unknown'],
 status: ['accepted','queued','running','unknown','completed','failed','cancelled','expired','skipped'],
}
const selectClass='h-8 rounded-md border bg-background px-3 text-sm shadow-xs'
export function ModulePage({module:m}:{module:Module}){
 const {platform,control,preview,bootstrap}=useSession();const [liveData,setData]=useState<RecordValue|null>(null);const [liveError,setError]=useState<ApiError|null>(null);const [liveLoading,setLoading]=useState(false);const [refresh,setRefresh]=useState(0);const [q,setQ]=useState(()=>new URLSearchParams(location.search).get('q')||'');const [facets,setFacets]=useState<Record<string,string[]>>({});const [page,setPage]=useState(0);const [sort,setSort]=useState<TableSort>(null);const [detail,setDetail]=useState<RecordValue|null>(null);const [action,setAction]=useState<{action:string;row?:RecordValue}|null>(null);const [store,setStore]=useState('platform');const [table,setTable]=useState('');const [tables,setTables]=useState<RecordValue[]>([]);const [readAt,setReadAt]=useState('')
 const [detailOpen,setDetailOpen]=useState(false)
 const [detailSourceScope,setDetailSourceScope]=useState<RecordValue|null>(null)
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
 // Q14: the database page searches on the server (whole table, same condition for total and paging); `q` is the input, `dbSearch` the applied keyword.
 const [dbSearch,setDbSearch]=useState(()=>(new URLSearchParams(location.search).get('q')||'').trim())
 // PG13: the access pages (dealers, applications, devices) page by id cursor on the server; search and filters are part of the same query as the total.
 const cursorPaged = m.path === '/access'
 useEffect(()=>{if(!database&&!cursorPaged)return;const next=q.trim();if(next===dbSearch)return;const timer=setTimeout(()=>{setDbSearch(next);setPage(0)},350);return()=>clearTimeout(timer)},[database,cursorPaged,q,dbSearch])
 const controlLog = m.id === 'tasks' || m.id === 'actions'
 const serverPaged = database || controlLog
 const [pageSize, setPageSize] = useState<number>(defaultTablePageSize)
 const offset = serverPaged ? page * pageSize : 0
 const remoteSort = serverPaged && sort ? sort.columnId + ':' + sort.direction : ''
 const remoteStatuses = controlLog ? (facets.task_status ?? facets.status)?.join(',') || '' : ''
 const remoteKinds = controlLog ? facets.kind?.join(',') || '' : ''
 const remoteSize = serverPaged ? pageSize : 0
 // Both facets are two-valued; ticking both is the same as no filter.
 const singleFacet = (key: string) => facets[key]?.length === 1 ? facets[key]![0] : ''
 const accessKey = JSON.stringify([m.id, pageSize, dbSearch, singleFacet('disabled'), singleFacet('role'), appFilter])
 const [cursorState, setCursorState] = useState<{ key: string; list: (string | null)[] }>({ key: accessKey, list: [null] })
 // cursors[n] is the id to start after for page n; a page's next_cursor makes the following page reachable.
 const cursors = cursorState.key === accessKey ? cursorState.list : [null]
 const currentCursorPage = Math.min(page, cursors.length - 1)
 const params = new URLSearchParams()
   if (m.id === 'supplier-costs') params.set('day', costDay)
   if (m.id === 'sync') params.set('job_id', submittedJob)
   if (database) {
     params.set('store', store)
     if (table) {
       params.set('table', table); params.set('field', dbField); params.set('value', dbValue)
       if (dbSearch) params.set('q', dbSearch)
     }
   }
   if (cursorPaged) {
     params.set('collection', m.collection); params.set('limit', String(pageSize))
     if (cursors[currentCursorPage]) params.set('cursor', cursors[currentCursorPage]!)
     if (dbSearch) params.set('q', dbSearch)
     if (singleFacet('disabled')) params.set('disabled', singleFacet('disabled'))
     if (m.id === 'dealers' && singleFacet('role')) params.set('role', singleFacet('role'))
     if (m.id === 'devices' && appFilter) params.set('app_id', appFilter)
   }
   if (m.id === 'actions' && serverFilter) params.set('action', serverFilter)
   if (controlLog && remoteStatuses) params.set('statuses', remoteStatuses)
   if (m.id === 'tasks') params.set('with_filter_options','1')
   if (controlLog && remoteKinds) params.set('kinds', remoteKinds)
   if ((database && table) || controlLog) {
     params.set('offset', String(offset))
     params.set('limit', String(remoteSize))
   }
   if (remoteSort) params.set('sort',remoteSort)
 const path = m.path + (params.size ? '?' + params : '')
 const reuse = !controlLog && m.id !== 'sync'
 const listRead = useClientList(client,path,refresh,reuse && !preview && m.id !== 'guide')
 const data = reuse ? listRead.data ?? null : liveData
 const sourceScope=data?.source_scope as RecordValue|undefined
 const readonlySource=sourceScope?.readonly===true
 const error = reuse ? listRead.error as ApiError | undefined : liveError
 const loading = reuse ? listRead.loading : liveLoading
 useEffect(() => { setTables([]) }, [client,preview,store])
 useEffect(() => {
   setData(null)
   setReadAt('')
 }, [client,preview,m.id,m.path,costDay,store,table,submittedJob,dbField,dbValue,dbSearch,serverFilter,database,controlLog,offset,remoteSize,remoteSort,remoteStatuses,remoteKinds])
 useEffect(() => {
   if (!listRead.data) return
   setReadAt(new Date().toLocaleTimeString('zh-CN'))
   if (listRead.data.complete === false) toast.warning('目录尚不完整', {description:'当前仅展示已加载记录。',id:'service-list:incomplete:' + m.id})
   if (Array.isArray(listRead.data.tables)) setTables(listRead.data.tables as RecordValue[])
 }, [listRead.data])
 useEffect(() => {
   if (listRead.error && [401,403].includes((listRead.error as ApiError).status)) setTables([])
 }, [listRead.error])
 useEffect(() => {
   setError(null)
   if (reuse || preview || !client || m.id === 'guide' || (m.id === 'sync' && !submittedJob)) {
     setLoading(false)
     return
   }
   const abort = new AbortController()
   setLoading(true)
   // Task and synchronization state always comes from a fresh live read.
   client.request(path, undefined, abort.signal)
     .then(result => {
       if (abort.signal.aborted) return
       setData(result); setReadAt(new Date().toLocaleTimeString('zh-CN'))
       if (Array.isArray(result.tables)) setTables(result.tables as RecordValue[])
     })
     .catch(e => { if (!abort.signal.aborted) { if ([401,403].includes(e.status)) { setData(null); setTables([]) } setError(e); toast.error('读取列表失败', {description:e.message}) } })
     .finally(() => { if (!abort.signal.aborted) setLoading(false) })
   return () => abort.abort()
 }, [client,preview,m.id,m.path,refresh,costDay,store,table,submittedJob,dbField,dbValue,dbSearch,serverFilter,database,controlLog,offset,remoteSize,remoteSort,remoteStatuses,remoteKinds])
 useEffect(()=>{if(m.id!=='sync'||(data?.job as RecordValue)?.state!=='running')return;const timer=setTimeout(()=>setRefresh(x=>x+1),1000);return()=>clearTimeout(timer)},[data,m.id])
 const rows=useMemo(()=>{if(!data)return [];if(m.id==='capabilities'){
 const items=(data.items??[]) as RecordValue[]
 return [...items,...Object.entries(data.defaults??{}).filter(([k])=>!items.some(r=>r.capability_id===k&&!r.tenant_id&&!r.app_id&&!r.configuration_id)).map(([capability_id,state])=>({capability_id,state,enabled:state==='enabled'}))] as RecordValue[]
 };const raw=m.id==='sync'&&data.job?[data.job]:m.id==='database'?data.items:data[m.collection]??data.items;return Array.isArray(raw)?raw.filter(v=>v&&typeof v==='object') as RecordValue[]:[]},[data,m.collection,m.id])
 const filtered=useMemo(()=>{const source=serverPaged ? rows.slice(0, pageSize) : rows; const result=source.filter(r=>(!auditDay||chinaDate(r.created_at)===auditDay)&&(!attention||(m.id==='licenses'?r.binding_matches===false:m.id==='upstream'?['pending','failed','uncertain'].includes(String(r.sync_state)):r.status==='uncertain'))&&(cursorPaged||m.id!=='devices'||!appFilter||r.app_id===appFilter)&&(database||cursorPaged||JSON.stringify(redact(r)).toLowerCase().includes(q.toLowerCase()))&&(controlLog||cursorPaged|| Object.entries(facets).every(([field,values]) => !values.length || values.includes(display(r[field])))));if (sort && !serverPaged) {
   const order = sort.direction === 'asc' ? 1 : -1
   result.sort((a, b) => {
     const left = a[sort.columnId], right = b[sort.columnId]
     if (left == null || right == null) return left == null ? (right == null ? 0 : 1) : -1
     if (moneyFields.has(sort.columnId)) {
       const unit = recordOrder.compare(String(a.unit),String(b.unit))
       return unit || order * compareAmount(String(left), String(right))
     }
     return order * (typeof left === 'number' && typeof right === 'number'
       ? left - right : recordOrder.compare(display(left), display(right)))
   })
 }
 return result},[rows,q,facets,controlLog,cursorPaged,sort,appFilter,m.id,attention,auditDay,serverPaged,pageSize])
 const total = !data ? undefined : serverPaged || cursorPaged
   ? typeof data.total === 'number' ? data.total : undefined
   : filtered.length
 const currentPage = cursorPaged ? currentCursorPage : !serverPaged && total !== undefined
   ? Math.min(page, Math.max(0, Math.ceil(total / pageSize) - 1)) : page
 const visible = serverPaged || cursorPaged ? filtered : filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
 const hasNext = database ? !!table && (rows.length > pageSize || !!data?.has_more)
   : controlLog ? !!data?.next_cursor : cursorPaged ? data?.has_more === true && typeof data.next_cursor === 'string' : (currentPage + 1) * pageSize < filtered.length
 const nextCursor = cursorPaged && typeof data?.next_cursor === 'string' ? data.next_cursor : null
 useEffect(() => {
   if (!cursorPaged || !data) return
   // A removed last row can leave the page empty while earlier pages exist: step back to a page that still has rows.
   if (!rows.length && currentCursorPage > 0) { setPage(currentCursorPage - 1); return }
   setCursorState(previous => {
     const base = previous.key === accessKey ? previous.list : [null]
     // Later pages stay reachable while their start still follows from this page's next cursor.
     const list = !nextCursor ? base.slice(0, currentCursorPage + 1)
       : base[currentCursorPage + 1] === nextCursor ? base : [...base.slice(0, currentCursorPage + 1), nextCursor]
     return previous.key === accessKey && previous.list.length === list.length && previous.list.every((cursor, index) => cursor === list[index]) ? previous : { key: accessKey, list }
   })
 }, [cursorPaged, data, rows.length, currentCursorPage, nextCursor, accessKey])
 const dbColumns = (data?.id === table && data?.store === store ? data.columns : tableSpec?.columns) as string[] | undefined
 const columns: Module['columns'] = database ? (dbColumns ?? []).map(key => [key, key]) : m.columns
 const isRoot=preview||bootstrap?.principal.role==='superadmin';const create=m.id==='dealers'?isRoot?'create_dealer':null:m.id==='applications'?'create_application':m.id==='devices'?'create_device':null
 const rowActions=(row:RecordValue)=>m.id==='dealers'?[['set_plan','调整权益'],...(isRoot&&row.id!=='root'?[['rotate_login','轮换口令'],['disable_dealer',row.disabled?'启用账号':'停用账号']]:[])]:m.id==='applications'?[['configure_application','编辑'],['delete_application','删除']]:m.id==='devices'?[['configure_device','编辑绑定'],['reveal_device_key','查看 SK'],['delete_device_key','删除 SK']]:[]
 const [guideBusy,setGuideBusy] = useState(false)
 const refreshButton = <Button variant="outline" disabled={preview||loading||(m.id==='guide'&&guideBusy)} onClick={()=>setRefresh(x=>x+1)}><RefreshCw size={15} className={loading?'animate-spin':''}/>刷新</Button>;
 function openDetail(row: RecordValue) {
   const kind = m.id === 'dealers' ? 'account' : m.id === 'devices' ? 'device' : database ? String(data?.detail || '') : ''
   if (kind) {
     setActivity({ kind: kind === 'account' ? 'account' : 'device', id: String(kind === 'device_key' ? row.device_id : row.id) })
   } else {
     setDetail(row); setDetailSourceScope(sourceScope??null); setDetailOpen(true)
   }
 }
 function columnFilter(key:string) {
   if (!facetFields[m.id]?.includes(key)) return undefined
   const values = facets[key] ?? []
   if (cursorPaged) return { options: key === 'role' ? [['dealer', '代理商'], ['superadmin', '超级管理员']] as const : [['0', '否'], ['1', '是']] as const,
     values, onChange: (selected: string[]) => { setFacets(previous => ({ ...previous, [key]: selected })); setPage(0) } }
   const remoteOptions = key === 'kind' ? (data?.kinds ?? []) as string[] : controlOptions[key]
   const choices = new Set([...(controlLog ? remoteOptions : []), ...rows.map(row => display(row[key])), ...values])
   return {
     options: [...choices].map(value => [value, statuses[value] || value] as const),
     values, onChange: (selected:string[]) => {setFacets(previous => ({...previous,[key]:selected})); setPage(0)},
   }
 }
 const tableColumns: DataColumn<RecordValue>[] = columns.map(([key, label, align]) => ({
   id: key, label: database ? '字段 ' + key : label, align,
   header: label + (m.id === 'audit' && key === 'created_at' ? '（北京时间）' : ''),
   filter: columnFilter(key),
   sortable: database ? ((data?.sortable ?? tableSpec?.sortable ?? []) as string[]).includes(key)
     : m.id !== 'sync' && !(m.id === 'bindings' && key === 'status') && !facetFields[m.id]?.includes(key) && !['sync_status','can_delete','connections','plan'].includes(key),
   cell: row => {
     if (['freshness','alert','status','state','sync_status','task_status','biz_status','sync_state','role','disabled','enabled','binding_matches'].includes(key))
       return <StatusBadge value={row[key]} field={key} inTable />
     if (m.id === 'procurement' && key === 'vendor') return <span className="inline-flex items-center gap-2"><ProviderIcon vendor={String(row.vendor)} size={16} />{display(row.vendor)}</span>
     if (key === 'plan') return row.plan ? `${display((row.plan as RecordValue).max_apps)} 个应用 · 并发 ${display((row.plan as RecordValue).concurrency)}` : '未配置权益'
     if (m.id === 'audit' && key === 'created_at') return displayChinaTime(row[key])
     return display((redact(row) as RecordValue)[key])
   },
 }))
 if (columns.length) tableColumns.push({
   id: 'row-actions', header: '操作', fixed: true,
   cell: row => <>
     <Button size="sm" variant="ghost" onClick={() => openDetail(row)}>详情</Button>
     <ModuleActions id={m.id} row={row} data={data} onSaved={() => setRefresh(x => x + 1)} />
     {m.id === 'applications' && <>
       <Link to="/$module" params={{module:'devices'}} search={{app:String(row.id)}}>下属 SK</Link>
       {!readonlySource&&<Button variant="ghost" size="sm" disabled={!!row.disabled}
         onClick={() => setAction({ action:'create_device', row:{app_id:row.id,dealer_id:row.dealer_id} })}>创建 SK</Button>}
     </>}
     {m.id === 'devices' && <ClientLaunch device={String(row.id)} />}
     {(readonlySource?[]:rowActions(row)).map(([action,label]) => <Button key={action} size="sm" variant="ghost" className={action.startsWith('delete_') ? 'text-destructive' : undefined}
       disabled={(action==='delete_application'&&Number(row.device_count)>0) ||
         (action==='set_plan'&&!isRoot&&!(row.plan as RecordValue)?.concurrency_editable)}
       onClick={() => setAction({action,row})}>{label}</Button>)}
   </>,
 })
 const tableId = database ? [m.id, store, table].join(':') : m.id
 const columnPrefs = useTableColumns('service', tableId, tableColumns)
 if (m.id === 'guide') return <>
   <ListPageHeader description={m.description} actions={refreshButton} />
   <Guide refresh={refresh} onBusy={setGuideBusy} />
 </>
 let tableState
 if (loading && !data && !controlLog) {
   tableState = <ListLoading label="正在读取管理服务…" />
 } else if (error && !filtered.length) {
   tableState = <></>
 } else if (preview) {
   tableState = <Empty title="登录后查看真实数据" text="当前为页面布局预览。这里没有示例业务记录，也不会请求或修改管理数据。" />
 } else if (database && !table) {
   tableState = <Empty title="选择一个数据表开始检查" text="可选数据表由服务端白名单提供，字段与分页继续遵循原管理接口。" />
 } else if ((!loading || data) && !filtered.length && (cursorPaged || !Object.values(facets).some(values=>values.length))) {
   const hasFilters = (database ? !!dbSearch||!!dbValue : cursorPaged ? !!dbSearch||Object.values(facets).some(values=>values.length) : !!q) || !!appFilter || !!auditDay || attention
   const emptyText = m.id === 'sync' && !submittedJob ? '输入任务编号后查询原任务。' : '当前服务已返回空列表。'
   tableState = <Empty title={hasFilters ? '没有符合条件的记录' : '暂无记录'}
     text={hasFilters ? '尝试调整搜索、所属应用、日期或状态筛选。' : emptyText} />
 }
 return <><ListPage description={m.description}
   actions={<>
     <ModuleActions id={m.id} data={data} onSaved={() => setRefresh(x => x + 1)} />
     {create && !readonlySource && <Button disabled={preview} onClick={() => setAction({action:create})}>
       <Plus size={16} />{m.id === 'dealers' ? '新建代理商' : m.id === 'applications' ? '新建应用' : '新建 SK'}
     </Button>}
   </>}
   filters={<>
 {sourceScope?.source==='SIMULATED'&&<div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge tone="warning">模拟只读</Badge></div>}
 {sourceScope?.source==='historical_snapshot'&&<div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge tone="info">历史快照 · 只读</Badge><span>内容时间：{displayChinaTime(sourceScope.content_checked_at??sourceScope.snapshot_checked_at)}</span></div>}
 {auditDay&&<div className="text-sm">{auditDay} · 北京时间 <Button size="sm" variant="link" onClick={()=>{setAuditDay('');setPage(0)}}>查看全部日期</Button></div>}
 {attention&&<div className="text-sm">仅显示工作台待处理记录 <Button size="sm" variant="link" onClick={()=>{setAttention(false);setPage(0)}}>查看全部</Button></div>}
 {m.id==='bindings'&&data?.has_more===true&&<ListTruncatedNotice shown={rows.length} noun="待核对的绑定任务"/>}
 {m.note&&!['voices','upstream'].includes(m.id)&&<div className="rounded-lg border bg-muted/30 px-4 py-3 text-sm leading-6 text-muted-foreground">{m.note}</div>}
 <ListToolbar refresh={refreshButton}>
 {m.id==='actions'&&<form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();setServerFilter(filterDraft);setPage(0)}}><Input aria-label="动作或能力" placeholder="动作或能力，例如 conversation.turn" value={filterDraft} onChange={e=>setFilterDraft(e.target.value)} className="h-8 w-64 min-w-0 max-w-full"/><Button size="sm" variant="outline" disabled={preview}>查询</Button></form>}
 {m.id==='devices'&&<FilterField label="所属应用"><AccessPicker layout="inline" client={platform} collection="applications" noun="应用" value={appFilter} onChange={e=>{setAppFilter(e);setPage(0)}} emptyLabel="全部应用"/></FilterField>}
 {m.id==='supplier-costs'&&<DatePicker label="成本账期（北京时间）" value={costDay} required onChange={date=>{setCostDay(date);setPage(0)}} />}
 {m.id==='sync'&&<form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();setSubmittedJob(jobId.trim());setRefresh(x=>x+1)}}><Input aria-label="同步任务编号" placeholder="输入保存 APP 后返回的同步任务 ID" value={jobId} onChange={e=>setJobId(e.target.value)} className="h-8 w-64 min-w-0 max-w-full"/><Button size="sm" disabled={preview||loading||!jobId.trim()}>查询任务</Button></form>}
 {m.id==='database'&&<div className="flex min-w-0 flex-wrap items-center gap-2"><FilterField label="数据来源"><SelectControl aria-label="数据来源" className={selectClass} value={store} disabled={preview} onValueChange={e=>{setSort(null);setStore(e);setTable('');setTables([]);setDbField('');setDbValue('');setPage(0)}}><option value="platform">平台业务库</option><option value="upstream">上游快照库</option></SelectControl></FilterField><FilterField label="数据表"><SelectControl aria-label="数据表" className={selectClass} value={table} disabled={preview||!tables.length} onValueChange={e=>{setSort(null);setTable(e);setDbField('');setDbValue('');setPage(0)}}><option value="">选择白名单数据表</option>{tables.map(t=><option key={display(t.id)} value={display(t.id)}>{display(t.name??t.id)}</option>)}</SelectControl></FilterField></div>}
 {m.id==='database'&&table&&<form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();setDbValue(filterDraft);setPage(0)}}><SelectControl aria-label="筛选字段" className={selectClass + " max-w-48"} value={dbField} onValueChange={e=>{setDbField(e);setPage(0);setDbValue('');setFilterDraft('')}}><option value="">选择筛选字段</option>{dbFilters.map(k=><option key={k}>{k}</option>)}</SelectControl><Input aria-label="包含内容" value={filterDraft} onChange={e=>setFilterDraft(e.target.value)} className="h-8 w-40 min-w-0 max-w-full" maxLength={200}/><Button size="sm" disabled={!dbField}>筛选此表</Button></form>}
   <div className="relative w-56 min-w-0 max-w-full"><Search className="absolute top-2 left-3 size-4 text-muted-foreground"/><Input aria-label="搜索记录" placeholder={database?"搜索当前数据表的全部记录…":cursorPaged?"搜索名称或编号…":"搜索当前已加载记录…"} className="h-8 pl-9" value={q} maxLength={database?200:cursorPaged?80:undefined} onChange={e=>{setQ(e.target.value);if(!database&&!cursorPaged)setPage(0)}}/></div>

   <span className="text-xs text-muted-foreground">{data?database||cursorPaged?`${typeof total==='number'?`共 ${total} 条匹配 · `:''}本页 ${rows.length} 条`:`${filtered.length} 条匹配 · ${rows.length} 条已加载`:'尚未加载'}</span>
 </ListToolbar>
   </>}
   pagination={<ListPagination page={currentPage + 1} maxPage={database ? Math.floor(1000000 / pageSize) + 1 : undefined} lastVisitedPage={cursorPaged ? cursors.length : undefined} onPageChange={target => setPage(target - 1)} pageSize={pageSize} total={total}
   totalLabel={data?.complete === false ? '已加载' : serverPaged || cursorPaged ? '查询共' : '共'}
   hasNext={hasNext && (!database || (currentPage + 1) * pageSize <= 1000000)} busy={loading || !data}
   summary={readAt && data ? `最近读取 ${readAt}` : undefined}
   onPageSize={size => { setPageSize(size); setPage(0) }}
   previous={() => setPage(currentPage - 1)} next={() => setPage(currentPage + 1)} />}>
   {!columns.length && tableState ? <div className={listTable}>{tableState}</div> :
     <DataTable columnEditor={columnPrefs.editor} empty={tableState} loading={loading && !data && <ListLoading label="正在读取管理服务…" />} sorting={{ value: sort, ...(cursorPaged ? { scope: 'page' as const } : {}), onChange: next => {
       setSort(next)
       if (!cursorPaged) setPage(0)
     } }} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={currentPage * pageSize} rows={tableState ? [] : visible} rowKey={(row,index) => display(row.id ?? row.code ?? row.sn ?? index)} />}
 </ListPage>
 {activity&&<ActivityDetail {...activity} onClose={()=>setActivity(null)}/>}
 {detail&&<RightDrawer open={detailOpen} title={m.title+" · 记录详情"} description="仅展示脱敏数据；密钥须通过专用查看操作获取。" onClose={()=>setDetailOpen(false)}>
 {detailSourceScope?.source==='SIMULATED'&&<div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge tone="warning">模拟只读</Badge></div>}
 {detailSourceScope?.source==='historical_snapshot'&&<div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge tone="info">历史快照 · 只读</Badge><span>内容时间：{displayChinaTime(detailSourceScope.content_checked_at??detailSourceScope.snapshot_checked_at)}</span></div>}
 <dl className="dialog-fields">{Object.entries(redact(detail) as RecordValue).map(([k,v])=><div key={k} ><dt className="break-words text-sm text-muted-foreground">{m.columns.find(([key])=>key===k)?.[1]??k}</dt><dd className="break-all whitespace-pre-wrap text-sm">{display(v)}</dd></div>)}</dl></RightDrawer>}
 {action&&<AccessDialog action={action.action} row={action.row} onClose={()=>setAction(null)} onSaved={()=>setRefresh(x=>x+1)}/>}
 </>
}
function Empty(props: { title: string; text: string }) {
 return <ListState {...props} illustration={<div aria-hidden="true" className="flex size-12 items-center justify-center rounded-xl border bg-muted/30"><AlertCircle className="size-5 text-muted-foreground"/></div>} />
}
