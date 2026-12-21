import { RequestNotification } from "../../shared/lists/request-notification";
import { useState, type ReactNode } from 'react';
import { FilterFields, type FilterItem } from '../../shared/lists/filter-fields';
import { defaultTablePageSize, DataTable, DeferredLoading, FilterField, ListPage, SelectControl, useNumberedPaging, type DataColumn } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateRangePicker } from '@xinyuzhou/admin-ui/date-picker';
import { GuardedDialog } from '@/components/shared/dialog';
import { useTableColumns } from '@/lib/table-columns';
import { useAdmin } from '../../auth/session';
import { adminRequest, apiPath, rows, str, type Row } from '../../infra/api';
import { useResourceRead } from '../../infra/resource';
import { useAuditDemo } from '../../security-audit-data';
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { ListPagination } from '../../shared/lists/list-pagination';
import { ListEmpty, ListLoading } from '../../shared/lists/list-layout';
import { LabelStatus, RecordBody, normalize, types, value, time, displayId, recordSource, FilingStatus, filingStatusNames } from './display';
import { FilingSettingsDialog } from './filing-settings';
import { InspectionPage } from './inspections';

const base = 'product/content-provenance';
const emptyFilters={content_id:'',produce_id:'',content_type:'',content_name:'',attachment_status:'',attachment_id:'',task_id:'',input_summary:'',user_query:'',filing_status:'',start_date:'',end_date:''};
function Detail({id,close,demo}:{id:string;close:()=>void;demo:boolean}) {
  const {token}=useAdmin();
  const read=useResourceRead(base+'/records/'+encodeURIComponent(id));
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const record=read.data;
  async function download(original=false,attachment=false) { setBusy(true);setError('');try {const file=await adminRequest(token,base+'/records/'+encodeURIComponent(id)+(attachment?'/attachment':original?'/original':'/artifact'));const binary=atob(str(file.content_base64));const blob=new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:str(file.mime_type)});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=str(file.file_name);a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){setError((e as Error).message);}finally{setBusy(false);} }
  return <GuardedDialog title="内容详情" className="sm:max-w-4xl" scrollBody initialFocus="title" onClose={close} busy={busy} footer={record&&record.content_type!=='image'&&<>{record.attachment_id&&<Button variant="outline" disabled={busy||record.configuration_status==='missing_producer_configuration'} onClick={()=>void download(false,true)}>{record.attachment_mime_type==='application/json'?'下载带标识成品':'下载 TXT 附件'}</Button>}<Button variant="outline" disabled={busy} onClick={()=>void download(true)}>导出原文（不含标识）</Button><Button title={record.configuration_status==='historical_unmarked'?'原始文件未留存生成标识，正式登记编号不生成原始溯源文件包。':record.configuration_status!=='configured'?'生成主体未配置，无法下载完整溯源文件包。':undefined} disabled={busy||record.configuration_status!=='configured'} onClick={()=>void download()}>{busy?'正在读取…':'下载溯源文件包'}</Button></>}>
    {(read.error||error)&&<p role="alert" className="text-sm text-destructive">{read.error||error}</p>}{read.loading&&<DeferredLoading>正在读取详情…</DeferredLoading>}{record&&<RecordBody record={record}/>}</GuardedDialog>;
}
export function ContentProvenancePage({inspect=false}:{inspect?:boolean}) {
  const {target}=useAdmin();
  const demo=useAuditDemo();
  const [modeLocked,setModeLocked]=useState(false);
  if(target.version!=='v1')return <ListEmpty title="此功能仅在 v1 管理环境提供"/>;
  return <section className="grid min-w-0 gap-4">{inspect?<InspectionPage demo={demo} onModeLockChange={setModeLocked}/>:<Records demo={demo}/>}</section>;
}
function ContentThumbnail({record,onClick}:{record:Row;onClick:()=>void}) {
 const content=str(record.text_content),previewUrl=str(record.preview_url);
 const [failedUrl,setFailedUrl]=useState('');
 const canPreview=!!previewUrl&&failedUrl!==previewUrl;
 const lines=content.split(/\r?\n/).flatMap(line=>line.match(/.{1,18}/gu)||['']).slice(0,10);
 return <button type="button" onClick={onClick} aria-label={`预览 ${str(record.id)}`} title="查看完整留存内容" className="flex size-12 items-center justify-center rounded-md border bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
  {record.content_type==='image'&&!canPreview?<span title={failedUrl===previewUrl&&previewUrl?'图片文件读取失败，请刷新重试或核对素材。':str(record.preview_error)} className="px-1 text-center text-[10px] leading-tight whitespace-normal text-muted-foreground">{failedUrl===previewUrl&&previewUrl?'图片读取失败':record.preview_status==='missing'?'未找到原图':'图片读取未配置'}</span>:record.content_type==='image'&&record.preview_url?<img src={previewUrl} onError={()=>setFailedUrl(previewUrl)} alt="图片素材缩略图" loading="lazy" className="size-full rounded-[inherit] object-contain"/>:<svg role="img" aria-label="TXT 文档缩略图" viewBox="0 0 100 125" className="size-full text-foreground">
   <path d="M77 0v23h23" fill="currentColor" opacity="0.08"/>
   <text x="10" y="16" fontSize="8" fill="currentColor" opacity="0.65">TXT</text>
   {lines.map((line,index)=><text key={index} x="9" y={30+index*8} fontSize="5" fill="currentColor">{line}</text>)}
   {!content&&<text x="9" y="45" fontSize="7" fill="currentColor">未留存预览</text>}
  </svg>}
 </button>;
}
function Records({demo}:{demo:boolean}) {
  const {profile}=useAdmin();
  const [filingOpen,setFilingOpen]=useState(false);
  const [draft,setDraft]=useState({...emptyFilters});
  const [filters,setFilters]=useState(draft),[detail,setDetail]=useState('');
  const paging=useNumberedPaging(JSON.stringify([demo,filters]),defaultTablePageSize);
  const params=new URLSearchParams({...filters,page:String(paging.page),page_size:String(paging.pageSize)});
  const read=useResourceRead(apiPath(base+'/records',params));
  const items=rows(read.data?.items);
  const normalizedItems=(items).map(normalize);
  const total=typeof read.data?.total==='number'?read.data.total:undefined;
  const shortText=(text:unknown,title?:string)=><span className="block max-w-52 truncate" title={title||str(text)}>{value(text)}</span>;
  const columns:DataColumn<Row>[]=[
    {id:'id',header:'内容ID',cell:r=>shortText(displayId(r.id),str(r.id))},
    {id:'preview',header:'预览',cell:r=><ContentThumbnail record={r} onClick={()=>setDetail(str(r.id))}/>},
    {id:'summary',header:'内容摘要',cell:r=>shortText(str(r.text_content).replace(/<\/?[A-Za-z_][^<>]*>/g,'').replace(/\s+/g,' ').slice(0,160)||(r.content_type==='image'?'暂无关联文字':''))},
    {id:'produce_id',header:'ProduceID',cell:r=>shortText(displayId(r.produce_id),r.produce_id_kind==='asset_registration'?`素材登记编号（不代表 AI 生成）：${str(r.produce_id)}`:str(r.produce_id))},
    {id:'source',header:'记录来源',cell:r=>recordSource(r)},
    {id:'name',header:'内容名称',cell:r=>shortText(r.content_name||(r.content_type==='image'?'未关联名称':''),r.content_name_source==='content_first_line'?`由留存内容首个可读行生成的摘要（已去除标签），非原始名称：${str(r.content_name)}`:undefined)},
    {id:'attachment',header:'附件ID',cell:r=>r.attachment_id?shortText(displayId(r.attachment_id),str(r.attachment_id)):<span className="text-muted-foreground">未关联</span>},
    {id:'task',header:'任务ID',cell:r=>r.task_id?shortText(displayId(r.task_id),str(r.task_id)):r.content_type==='image'?<span className="text-muted-foreground">不适用</span>:shortText(displayId(r.task_id),str(r.task_id))},
    {id:'input',header:'输入摘要',cell:r=>r.input_summary?shortText(r.input_summary):<span className="text-muted-foreground">{r.content_type==='image'?'不适用':'未留存'}</span>},
    {id:'user',header:'用户ID',cell:r=>shortText(displayId(r.user_id),str(r.user_id))},
    {id:'type',header:'内容类型',cell:r=>types[str(r.content_type)]||value(r.content_type)},
    {id:'filing',header:'备案状态',cell:r=><FilingStatus status={r.filing_status}/>},
    {id:'time',header:'记录时间',cell:r=><span title={r.configuration_status==='local_image_example'?'图片生成时间':r.content_type==='image'?'图片素材更新时间':'文本生成或原任务创建时间'}>{time(r.created_at)}</span>},
    {id:'explicit',header:'显式标识',cell:r=><LabelStatus status={r.explicit_label_status}/>},
    {id:'implicit',header:'隐式标识',cell:r=><LabelStatus status={r.implicit_label_status}/>},
    {id:'action',header:'操作',cell:r=><Button size="sm" variant="link" onClick={()=>setDetail(str(r.id))}>查看详情</Button>},
  ];
  const prefs=useTableColumns('business','content-provenance',columns);
  const field=(id:keyof typeof emptyFilters,label:string,node:ReactNode,pinned?:boolean):FilterItem=>({id,label,node,pinned,active:!!(draft[id]||filters[id]),onClear:()=>clear({[id]:''})});
  // Removing a condition drops it from the draft and the applied query together, like the other removable chips.
  const clear=(patch:Partial<typeof emptyFilters>)=>{setDraft(d=>({...d,...patch}));if(Object.keys(patch).some(key=>filters[key as keyof typeof filters])){setFilters(f=>({...f,...patch}));paging.goToPage(1);}};
  return <><ListPage label="生成内容台账" filters={<form onSubmit={e=>{e.preventDefault();setFilters(Object.fromEntries(Object.entries(draft).map(([key,v])=>[key,v.trim()])) as typeof draft);paging.goToPage(1);}}><ListToolbar embedded refresh={read.refresh} loading={read.loading} actions={['superadmin','admin'].includes(str(profile?.role))&&<Button type="button" variant="outline" onClick={()=>setFilingOpen(true)}>备案配置</Button>}>
    <FilterFields pinnedCount={0} items={[
      field('content_id','内容ID',<FilterField label="内容ID"><Input value={draft.content_id} maxLength={160} placeholder="内容ID包含" onChange={e=>setDraft({...draft,content_id:e.target.value})}/></FilterField>,true),
      field('produce_id','ProduceID',<FilterField label="ProduceID"><Input value={draft.produce_id} maxLength={160} placeholder="生成编号包含" onChange={e=>setDraft({...draft,produce_id:e.target.value})}/></FilterField>),
      field('content_type','内容类型',<FilterField label="内容类型"><SelectControl value={draft.content_type} onValueChange={content_type=>setDraft({...draft,content_type})}><option value="">全部</option>{Object.entries(types).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SelectControl></FilterField>,true),
      field('content_name','内容名称',<FilterField label="内容名称"><Input value={draft.content_name} maxLength={160} placeholder="去标签后的内容名称包含" onChange={e=>setDraft({...draft,content_name:e.target.value})}/></FilterField>),
      field('attachment_status','附件ID',<FilterField label="附件ID"><SelectControl value={draft.attachment_status} onValueChange={attachment_status=>setDraft({...draft,attachment_status})} title="按真实持久化附件的关联状态筛选。"><option value="">全部</option><option value="unlinked">未关联</option><option value="linked">已关联</option></SelectControl></FilterField>),
      field('attachment_id','附件ID查询',<FilterField label="附件ID查询"><Input value={draft.attachment_id} maxLength={160} placeholder="附件ID包含" onChange={e=>setDraft({...draft,attachment_id:e.target.value})}/></FilterField>),
      field('task_id','任务ID',<FilterField label="任务ID"><Input value={draft.task_id} maxLength={160} placeholder="任务ID包含" onChange={e=>setDraft({...draft,task_id:e.target.value})}/></FilterField>),
      field('input_summary','输入摘要',<FilterField label="输入摘要"><Input value={draft.input_summary} maxLength={160} placeholder="输入摘要包含" onChange={e=>setDraft({...draft,input_summary:e.target.value})}/></FilterField>),
      field('user_query','用户ID',<FilterField label="用户ID"><Input value={draft.user_query} maxLength={320} placeholder="手机号 / 邮箱 / 用户ID / 昵称" onChange={e=>setDraft({...draft,user_query:e.target.value})}/></FilterField>,true),
      field('filing_status','备案状态',<FilterField label="备案状态"><SelectControl value={draft.filing_status} onValueChange={filing_status=>setDraft({...draft,filing_status})} title="按当前租户与模型的备案配置筛选。"><option value="">全部</option>{Object.entries(filingStatusNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SelectControl></FilterField>),
      {id:'dates',label:'记录时间',pinned:true,active:!!(draft.start_date||draft.end_date||filters.start_date||filters.end_date),onClear:()=>clear({start_date:'',end_date:''}),node:<span title="文本为留存生成或原任务创建时间；图片为素材更新时间。"><DateRangePicker label="记录时间" fromLabel="记录时间（起）" toLabel="记录时间（止）" value={{from:draft.start_date,to:draft.end_date}} onChange={next=>setDraft({...draft,start_date:next.from,end_date:next.to})}/></span>},
    ]}/>
    <Button type="submit" size="sm">查询</Button><Button type="button" size="sm" variant="outline" onClick={()=>{setDraft({...emptyFilters});setFilters({...emptyFilters});paging.goToPage(1);}}>重置</Button>
    </ListToolbar></form>} pagination={(!read.error||!!read.data)&&<ListPagination page={paging.page} pageSize={paging.pageSize} total={total} hasPrevious={paging.hasPrevious} hasNext={total!==undefined&&paging.page*paging.pageSize<total} loading={read.loading} onPageChange={paging.goToPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onNext={paging.next}/> }>
    <RequestNotification title={read.data?'台账刷新失败':'台账加载失败'} message={read.error} retained={!!read.data} onRetry={read.refresh}/>
    {(!read.error||!!read.data)&&<DataTable columns={prefs.visibleColumns} columnEditor={prefs.editor} sizing={prefs.sizing} rows={normalizedItems} rowKey={r=>str(r.id)} rowOffset={(paging.page-1)*paging.pageSize} loading={read.loading&&!read.data&&<ListLoading/>} empty={!read.error&&<ListEmpty title={Object.values(filters).some(Boolean)?'没有匹配的生成内容':'暂无生成内容记录'} description={Object.values(filters).some(Boolean)?'请调整筛选条件后重试。':'仅在生成结果实际留存后产生记录。'} action={Object.values(filters).some(Boolean)&&<Button type="button" variant="outline" onClick={()=>{setDraft({...emptyFilters});setFilters({...emptyFilters});paging.goToPage(1);}}>清除筛选</Button>}/>}/>}
  </ListPage>{filingOpen&&<FilingSettingsDialog onClose={()=>setFilingOpen(false)} onSaved={()=>{setFilingOpen(false);read.refresh();}}/>}{detail&&<Detail key={demo+'-'+detail} id={detail} demo={demo} close={()=>setDetail('')}/>}</>;
}
