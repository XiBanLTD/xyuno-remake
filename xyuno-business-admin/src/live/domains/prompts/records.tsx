import { useTableColumns } from "@/lib/table-columns";
import { useEffect, useMemo, useState } from 'react';
import { DataTable, DeferredLoading, ListPage, useNumberedPaging, type DataColumn } from '@xinyuzhou/admin-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { GuardedDialog } from '@/components/shared/dialog';
import { useAdmin } from '../../auth/session';
import { demoMode } from '@/demo/mode';
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { ListPagination } from '../../shared/lists/list-pagination';
import { ListEmpty } from '../../shared/lists/list-layout';
import { date as displayChinaTime } from '../workflows/shared';
import { createPromptClient } from './api';
import { canManagePrompts } from './page';

type FileRecord = {
  id:string; kind:'export'|'send'; actor_id:string; actor_name:string; created_at:string;
  source_ip:string|null; ip_source:'socket'|'unknown'; prompt_id:string; prompt_name:string; version:number;
  delivery?:'json'|'file'; format:'markdown'|'xml'; mode:'template'|'filled'; filename:string; content_type:string; checksum:string;
  status:string; error:string|null; target_server:{id:string;name:string;address:string}|null;
  operation_id:string|null; verified_at:string|null; content?:string;
};
const statuses: Record<string, { label: string; color: string }> = {
  received: { label: '接收端已确认接收', color: 'border-success/30 bg-success/10 text-success' },
  generated: { label: '已生成', color: 'border-success/30 bg-success/10 text-success' },
  succeeded: { label: '接收端已确认接收', color: 'border-success/30 bg-success/10 text-success' },
  pending: { label: '进行中', color: 'border-info/30 bg-info/10 text-info' },
  failed: { label: '失败', color: 'border-destructive/30 bg-destructive/10 text-destructive' },
  unknown: { label: '结果未知', color: 'border-warning/30 bg-warning/10 text-warning' },
};
function RecordStatus({ value }: { value: string }) {
  const status = statuses[value];
  return <Badge variant="outline" className={status?.color ?? 'bg-muted text-muted-foreground'}>{status?.label ?? value}</Badge>;
}
export function PromptRecordsPage({ kind }: { kind:'export'|'send' }) {
  const { token, profile } = useAdmin();
  const enabled = !!token && !demoMode && canManagePrompts(profile);
  const client = useMemo(() => createPromptClient(token), [token]);
  const paging = useNumberedPaging(kind, 20);
  const [result,setResult] = useState<{items:FileRecord[];total:number}|null>(null);
  const [loading,setLoading] = useState(false),[error,setError] = useState(''),[reload,setReload] = useState(0);
  const [detail,setDetail] = useState<FileRecord|null>(null),[opening,setOpening] = useState<string | null>(null);
  useEffect(() => { setResult(null); setDetail(null); }, [enabled,client,kind,paging.page,paging.pageSize]);
  useEffect(() => {
    if(!enabled) return;
    const ctl = new AbortController(); setLoading(true); setError('');
    void client.request<{items:FileRecord[];total:number}>(`/prompts/records?kind=${kind}&page=${paging.page}&page_size=${paging.pageSize}`,undefined,ctl.signal)
      .then(data => { if(!ctl.signal.aborted) setResult(data); })
      .catch((e:Error) => { if(!ctl.signal.aborted) setError(e.message); })
      .finally(() => { if(!ctl.signal.aborted) setLoading(false); });
    return () => ctl.abort();
  },[client,enabled,kind,paging.page,paging.pageSize,reload]);
  async function open(id:string) {
    setOpening(id);setError('');
    try { setDetail(await client.request<FileRecord>('/prompts/records/'+encodeURIComponent(id))); }
    catch(e) { setError((e as Error).message); }
    finally { setOpening(null); }
  }
  const columns:DataColumn<FileRecord>[] = [
    {id:'prompt',header:'提示词方案',cell:r=><span>{r.prompt_name} · v{r.version}</span>},
    {id:'file',header:'文件',cell:r=><span className="block max-w-64 truncate" title={r.filename}>{r.filename}</span>},
    {id:'actor',header:'操作人',cell:r=><span title={r.actor_id}>{r.actor_name}</span>},
    {id:'time',header:'操作时间',cell:r=>displayChinaTime(r.created_at)},
    {id:'ip',header:'IP（直连对端）',cell:r=>r.source_ip||'未知'},
    ...(kind==='send'?[{id:'delivery',header:'发送方式',cell:(r:FileRecord)=>r.delivery==='json'?'POST JSON':r.delivery==='file'?'POST Prompt 文件':'—'},{id:'server',header:'目标服务器',cell:(r:FileRecord)=>r.target_server?.name||'—'}]:[]),
    {id:'status',header:'结果',cell:r=><RecordStatus value={r.status} />},
    {id:'actions',header:'操作',cell:r=><Button size="sm" variant="ghost" disabled={!!opening} onClick={()=>void open(r.id)}>{opening === r.id ? '正在读取…' : '查看详情'}</Button>},
  ];
  const columnPrefs = useTableColumns("business", "prompt-records-"+kind, columns);
  return <section className="grid min-w-0 gap-4"><ListPage label={kind==='export'?'导出记录':'发送记录'}
    filters={enabled&&<ListToolbar embedded loading={loading} refresh={()=>setReload(n=>n+1)} />}
    pagination={enabled&&<ListPagination page={paging.page} pageSize={paging.pageSize} total={result?.total} hasPrevious={paging.page>1} hasNext={!!result&&paging.page*paging.pageSize<result.total} loading={loading} onPageChange={paging.goToPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onNext={paging.next} />}>
    <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">{kind==='export'?'记录服务端生成的文件，不代表文件已保存到设备。':'保留原出站发送流程的历史结果。第三方读取 Prompt 不会生成发送记录。'}</p>
    {!enabled?<ListEmpty title="当前身份无权查看提示词记录" />:<>{opening && <p role="status" className="text-sm text-muted-foreground">正在读取记录详情…</p>}{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}<DataTable columnEditor={columnPrefs.editor} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={(paging.page-1)*paging.pageSize} rows={result?.items??[]} rowKey={r=>r.id} loading={loading&&!result&&<DeferredLoading>正在加载记录…</DeferredLoading>} empty={<ListEmpty title={error?'记录加载失败':kind==='send'?'暂无发送记录':'暂无导出记录'} description={error?'请刷新重试。':kind==='send'?'暂无历史出站发送记录。':'从已保存版本下载文件后显示记录。'} />} /></>}
  </ListPage>{detail&&<GuardedDialog title={kind==='export'?'导出记录详情':'发送记录详情'} wide onClose={()=>setDetail(null)}>
    <dl className="dialog-fields"><div><dt>方案版本</dt><dd>{detail.prompt_name} · v{detail.version}</dd></div><div><dt>操作人</dt><dd>{detail.actor_name} · {detail.actor_id}</dd></div><div><dt>时间</dt><dd>{displayChinaTime(detail.created_at)}</dd></div><div><dt>IP（直连对端）</dt><dd>{detail.source_ip||'未知'} · {detail.ip_source==='socket'?'连接对端':'来源未知'}</dd></div><div><dt>文件</dt><dd className="break-all">{detail.filename} · {detail.format.toUpperCase()} · {detail.mode==='template'?'模板':'填值结果'}</dd></div><div><dt>结果</dt><dd><RecordStatus value={detail.status} />{detail.error&&' · '+detail.error}</dd></div>{kind==='send'&&<div><dt>发送方式</dt><dd>{detail.delivery==='json'?'POST JSON':detail.delivery==='file'?'POST Prompt 文件':'—'}</dd></div>}{detail.target_server&&<div><dt>目标服务器</dt><dd className="break-all">{detail.target_server.name} · {detail.target_server.id} · {detail.target_server.address}</dd></div>}<div><dt>SHA-256</dt><dd className="break-all">{detail.checksum}</dd></div></dl>
    <h3 className="mt-4 mb-2 text-sm font-medium">文件内容</h3><pre tabIndex={0} aria-label="记录文件内容" className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-xs">{detail.content}</pre>
  </GuardedDialog>}</section>;
}
