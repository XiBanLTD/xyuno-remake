import { useState } from 'react';
import { defaultTablePageSize, DataTable, DeferredLoading, FilterField, ListPage, SelectControl, useNumberedPaging, type DataColumn } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { GuardedDialog } from '@/components/shared/dialog';
import { useTableColumns } from '@/lib/table-columns';
import { useAdmin } from '../../auth/session';
import { adminRequest, rows, str, type Row } from '../../infra/api';
import { useResourceRead } from '../../infra/resource';
import { useAuditDemo } from '../../security-audit-data';
import { Badge } from '@/components/ui/badge';
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { ListPagination } from '../../shared/lists/list-pagination';
import { ListEmpty, ListLoading } from '../../shared/lists/list-layout';
import { LabelStatus, RecordBody, normalize, types, value, time } from './display';
import { InspectionPage } from './inspections';

const base = 'product/content-provenance';
function Detail({id,close,demo}:{id:string;close:()=>void;demo:boolean}) {
  const {token}=useAdmin();
  const read=useResourceRead(base+'/records/'+encodeURIComponent(id));
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const record=read.data;
  async function download(original=false) { setBusy(true);setError('');try {const file=await adminRequest(token,base+'/records/'+encodeURIComponent(id)+(original?'/original':'/artifact'));const binary=atob(str(file.content_base64));const blob=new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:str(file.mime_type)});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=str(file.file_name);a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){setError((e as Error).message);}finally{setBusy(false);} }
  return <GuardedDialog title="生成内容详情" wide scrollBody initialFocus="title" onClose={close} busy={busy} footer={record&&<><Button variant="outline" disabled={busy} onClick={()=>void download(true)}>下载文本原文</Button><Button title={record.configuration_status==='historical_unmarked'?'历史记录未留存生成标识，无法下载溯源文件包。':record.configuration_status!=='configured'?'生成主体未配置，无法下载完整溯源文件包。':undefined} disabled={busy||record.configuration_status!=='configured'} onClick={()=>void download()}>{busy?'正在读取…':'下载溯源文件包'}</Button></>}>
    {(read.error||error)&&<p role="alert" className="text-sm text-destructive">{read.error||error}</p>}{read.loading&&<DeferredLoading>正在读取详情…</DeferredLoading>}{record&&<RecordBody record={record}/>}</GuardedDialog>;
}
export function ContentProvenancePage({inspect=false}:{inspect?:boolean}) {
  const {target}=useAdmin();
  const demo=useAuditDemo();
  const [modeLocked,setModeLocked]=useState(false);
  if(target.version!=='v1')return <ListEmpty title="此功能仅在 v1 管理环境提供"/>;
  return <section className="grid min-w-0 gap-4">{inspect?<InspectionPage demo={demo} onModeLockChange={setModeLocked}/>:<Records demo={demo}/>}</section>;
}
function Records({demo}:{demo:boolean}) {
  const [draft,setDraft]=useState({user_query:'',start_date:'',end_date:'',content_type:''});
  const [filters,setFilters]=useState(draft),[detail,setDetail]=useState('');
  const paging=useNumberedPaging(JSON.stringify([demo,filters]),defaultTablePageSize);
  const params=new URLSearchParams({...filters,page:String(paging.page),page_size:String(paging.pageSize)});
  const read=useResourceRead(base+'/records?'+params);
  const items=rows(read.data?.items);
  const normalizedItems=(items).map(normalize);
  const total=typeof read.data?.total==='number'?read.data.total:undefined;
  const columns:DataColumn<Row>[]=[{id:'id',header:'记录编号',cell:r=><span className="block max-w-44 truncate" title={str(r.id)}>{value(r.id)}</span>},{id:'produce_id',header:'生成编号',cell:r=><span className="block max-w-52 truncate" title={str(r.produce_id)}>{value(r.produce_id)}</span>},{id:'source',header:'记录来源',cell:r=>value(r.source||'实时生成留存')},{id:'name',header:'内容名称',cell:r=>value(r.content_name)},{id:'user',header:'用户',cell:r=>value(r.user_id)},{id:'type',header:'类型',cell:r=>types[str(r.content_type)]||value(r.content_type)},{id:'time',header:'生成时间',cell:r=>time(r.created_at)},{id:'explicit',header:'显式标识',cell:r=><LabelStatus status={r.explicit_label_status}/>},{id:'implicit',header:'隐式标识',cell:r=><LabelStatus status={r.implicit_label_status}/>},{id:'action',header:'操作',cell:r=><Button size="sm" variant="link" onClick={()=>setDetail(str(r.id))}>查看详情</Button>}];
  const prefs=useTableColumns('business','content-provenance',columns);
  return <><ListPage label="生成内容台账" filters={<form onSubmit={e=>{e.preventDefault();setFilters({...draft,user_query:draft.user_query.trim()});paging.goToPage(1);}}><ListToolbar embedded refresh={read.refresh} loading={read.loading}>
    <FilterField label="用户查询"><Input value={draft.user_query} placeholder="手机号 / 邮箱 / 用户ID / 昵称" onChange={e=>setDraft({...draft,user_query:e.target.value})}/></FilterField>
    <FilterField label="类型"><SelectControl value={draft.content_type} onValueChange={content_type=>setDraft({...draft,content_type})}><option value="">全部</option>{Object.entries(types).map(([key,label])=><option key={key} value={key}>{label}</option>)}</SelectControl></FilterField>
    <FilterField label="开始日期"><Input type="date" value={draft.start_date} max={draft.end_date||undefined} onChange={e=>setDraft({...draft,start_date:e.target.value})}/></FilterField><FilterField label="结束日期"><Input type="date" value={draft.end_date} min={draft.start_date||undefined} onChange={e=>setDraft({...draft,end_date:e.target.value})}/></FilterField>
    <Button type="submit" size="sm">查询</Button><Button type="button" size="sm" variant="outline" onClick={()=>{const empty={user_query:'',start_date:'',end_date:'',content_type:''};setDraft(empty);setFilters(empty);paging.goToPage(1);}}>重置</Button>
    </ListToolbar></form>} pagination={<ListPagination page={paging.page} pageSize={paging.pageSize} total={total} hasPrevious={paging.hasPrevious} hasNext={total!==undefined&&paging.page*paging.pageSize<total} loading={read.loading} onPageChange={paging.goToPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onNext={paging.next}/> }>
    {read.error&&<p role="alert" className="text-sm text-destructive">{read.error}</p>}
    <DataTable columns={prefs.visibleColumns} columnEditor={prefs.editor} sizing={prefs.sizing} rows={normalizedItems} rowKey={r=>str(r.id)} rowOffset={(paging.page-1)*paging.pageSize} loading={read.loading&&!read.data&&<ListLoading/>} empty={<ListEmpty title={read.error?'台账加载失败':Object.values(filters).some(Boolean)?'没有匹配的生成内容':'暂无生成内容记录'} description={read.error?'请刷新重试。':'仅在生成结果实际留存后产生记录。'}/>}/>
  </ListPage>{detail&&<Detail key={demo+'-'+detail} id={detail} demo={demo} close={()=>setDetail('')}/>}</>;
}
