import { useEffect, useRef, useState } from 'react';
import { defaultTablePageSize, DataTable, DeferredLoading, FilterField, ListPage, SelectControl, useNumberedPaging, type DataColumn } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { GuardedDialog } from '@/components/shared/dialog';
import { useTableColumns } from '@/lib/table-columns';
import { useAdmin } from '../../auth/session';
import { adminRequest, ApiError, object, rows, str, type Row } from '../../infra/api';
import { useResourceRead } from '../../infra/resource';
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { ListPagination } from '../../shared/lists/list-pagination';
import { ListEmpty, ListLoading } from '../../shared/lists/list-layout';
import { Fields, RecordBody, value, time } from './display';

const base = 'product/content-provenance';
const nicknamePrefixes = ['晴川', '星河', '清风', '云间', '朝露', '晚枫', '月白', '青山'];
const nicknameSuffixes = ['小鹿', '飞鸟', '松果', '白鲸', '竹影', '溪流', '海棠', '晨星'];
function actorName(record: Row) {
  const name = str(record.actor_name).trim(), id = str(record.actor_id);
  if (name && name !== id && !['root', 'local-rehearsal-verifier'].includes(name.toLowerCase())) return name;
  const identity = id || name;
  if (!identity) return '—';
  let hash = 2166136261;
  for (const character of identity) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619) >>> 0;
  return `${nicknamePrefixes[hash % 8]}${nicknameSuffixes[(hash >>> 3) % 8]}${String(hash % 10000).padStart(4, '0')}`;
}
const statusNames: Record<string, string> = { matched: '标识与内容匹配', unmatched: '未匹配留存记录', missing_metadata: '缺少溯源标识', invalid_file: '无效文件', processing: '核验处理中', system_error: '系统异常（未完成核验）' };
function conclusion(record: Row) {
  if(record.historical_content_match===true)return '历史内容匹配，未含生成标识';
  if (record.status === 'matched' && record.artifact_hash_matches === false) return '内容匹配，文件字节不同';
  return statusNames[str(record.status)] || value(record.status);
}
function Conclusion({ record }: { record: Row }) {
  const matched = record.status === 'matched' && record.artifact_hash_matches === true;
  return <Badge variant="outline" className={matched ? 'border-success/30 bg-success/10 text-success' : record.status === 'invalid_file' ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-warning/30 bg-warning/10 text-warning'}>{conclusion(record)}</Badge>;
}
function VerificationBody({ record }: { record: Row }) {
  return <div className="grid gap-4">
    <div className="flex flex-wrap items-center gap-3"><Conclusion record={record}/><span className="text-sm text-muted-foreground">{time(record.created_at || record.verified_at)}</span></div>
    <p className="text-sm">{record.status === 'matched' ? record.artifact_hash_matches === true ? '七键标识、内容摘要与当前可见留存记录匹配，文件字节与对应溯源文件包一致。' : '标识和内容摘要匹配，但上传文件的字节与对应溯源文件包不同；不能据此认定文件未被修改。' : record.status === 'unmatched' ? '已解析标识，但当前权限范围内没有匹配记录；请核对文件来源和生成编号。' : record.historical_content_match===true ? '原文与当前可见历史生成记录的内容摘要完全匹配；文件未含生成标识，未验证数字签名，不能据此认定可信来源。' : record.status === 'missing_metadata' ? '文件未包含可识别的溯源标识，无法关联生成记录。缺少标识不代表内容不是 AI 生成。' : record.status === 'invalid_file' ? '本次文件解析未通过，已保存核验结论；请检查格式或内容完整性后重新核验。' : record.status === 'system_error' ? '系统处理异常，本次核验未完成。此状态不代表文件核验不通过，可按原请求重试恢复。' : record.status === 'processing' ? '本次核验仍在处理中，请刷新记录核实最终结果。' : '请查看本次保存的核验依据。'}</p>
    {record.error_message && <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{str(record.error_message)}</p>}
    <Fields items={[["核验编号", record.id || record.verification_id], ["记录来源", object(record.provenance).kind === "synthetic" ? "脱敏原创素材，经实际解析与摘要比对" : object(record.provenance).kind === "historical_snapshot" ? "历史核验记录，保留原始结论" : "实际文件核验"], ["来源批次", object(record.provenance).batch], ["文件名", record.file_name], ["文件类型", record.mime_type], ["文件大小", typeof record.file_size === 'number' ? `${record.file_size.toLocaleString()} 字节` : null], ["操作者", actorName(record)], ["租户", record.tenant_id], ["请求编号", record.request_id], ["内容摘要", record.content_matches === true ? '匹配' : record.content_matches === false ? '未匹配' : '未验证'], ["成品文件字节摘要", record.artifact_hash_matches === true ? '一致' : record.artifact_hash_matches === false ? '不一致或无可比对文件包' : '未验证'], ["上传文件 SHA-256", record.file_hash || record.artifact_hash], ["内容 SHA-256", record.content_hash], ["验证说明", record.verification]]}/>
    <section className="grid gap-2"><h4 className="text-sm font-medium">解析的溯源元数据</h4>{record.metadata ? <Fields items={['Label','ContentProducer','ProduceID','ReservedCode1','ContentPropagator','PropagateID','ReservedCode2'].map(key => [key, object(record.metadata)[key]])}/> : <p className="text-sm text-muted-foreground">本次未解析到有效溯源元数据。</p>}</section>
    <section className="grid gap-3"><h4 className="text-sm font-medium">关联记录快照</h4>{rows(record.matches).length ? rows(record.matches).map(row => <div key={str(row.id)} className="rounded-md border p-3"><RecordBody record={row}/></div>) : <p className="text-sm text-muted-foreground">本次未关联到当前权限范围内的生成记录。</p>}</section>
  </div>;
}
function VerificationDetail({ id, close }: { id: string; close: () => void }) {
  const read = useResourceRead(base + '/verifications/' + encodeURIComponent(id));
  return <GuardedDialog title="核验结果详情" onClose={close} wide initialFocus="title">{read.loading && <DeferredLoading>正在读取已保存的核验结果…</DeferredLoading>}{read.error && <div className="grid gap-2"><p role="alert" className="text-sm text-destructive">{read.error}</p><Button variant="outline" onClick={read.refresh}>重新读取</Button></div>}{read.data && <VerificationBody record={read.data}/>}</GuardedDialog>;
}
const initialFilters = { q: '', status: '', start_date: '', end_date: '' };
function VerificationHistory({ demo, version, lookup, onStart }: { demo: boolean; version: number; lookup: string; onStart: () => void }) {
  const [draft, setDraft] = useState(initialFilters), [filters, setFilters] = useState(initialFilters), [detail, setDetail] = useState('');
  const paging = useNumberedPaging(JSON.stringify([demo, filters]), defaultTablePageSize);
  const query = new URLSearchParams({ ...filters, page: String(paging.page), page_size: String(paging.pageSize) });
  const read = useResourceRead(base + '/verifications?' + query);
  const lastVersion = useRef(version);
  useEffect(() => { if (lastVersion.current !== version) { lastVersion.current = version; read.refresh(); } }, [version, read.refresh]);
  useEffect(() => setDetail(''), [demo]);
  useEffect(() => { if (lookup) { const next = { ...initialFilters, q: lookup }; setDraft(next); setFilters(next); } }, [lookup]);
  const total = typeof read.data?.total === 'number' ? read.data.total : undefined;
  const columns: DataColumn<Row>[] = [
    { id: 'file', header: '文件名', cell: row => <span className="block max-w-64 truncate" title={str(row.file_name)}>{value(row.file_name)}</span> },
    { id: 'time', header: '核验时间', cell: row => time(row.created_at) },
    { id: 'actor', header: '操作者', cell: row => actorName(row) },
    { id: 'status', header: '核验结论', cell: row => <Conclusion record={row}/> },
    { id: 'hash', header: '文件 SHA-256', cell: row => <span className="block max-w-44 truncate font-mono text-xs" title={str(row.file_hash)}>{value(row.file_hash)}</span> },
    { id: 'actions', header: '操作', cell: row => <Button variant="link" size="sm" onClick={() => setDetail(str(row.id))}>查看结果</Button> },
  ];
  const prefs = useTableColumns('business', 'provenance-verifications', columns);
  return <section aria-labelledby="verification-history-title" className="grid min-w-0 gap-3"><div className="flex flex-wrap items-center justify-between gap-2"><h2 id="verification-history-title" className="text-lg font-semibold">核验记录</h2><span className="text-sm text-muted-foreground">每次核验独立留存，可随时重看结果</span></div>
    <ListPage label="核验记录" filters={<form onSubmit={event => { event.preventDefault(); setFilters({ ...draft }); }}><ListToolbar embedded refresh={read.refresh} loading={read.loading} actions={<Button type="button" onClick={onStart}>发起文件核验</Button>}>
      <FilterField label="搜索"><Input aria-label="文件名、核验编号或请求编号" placeholder="文件名、编号或摘要" value={draft.q} onChange={event => setDraft({ ...draft, q: event.target.value })}/></FilterField>
      <FilterField label="结论"><SelectControl value={draft.status} onValueChange={status => setDraft({ ...draft, status })}><option value="">全部</option>{Object.entries(statusNames).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</SelectControl></FilterField>
      <FilterField label="开始日期"><Input type="date" max={draft.end_date || undefined} value={draft.start_date} onChange={event => setDraft({ ...draft, start_date: event.target.value })}/></FilterField>
      <FilterField label="结束日期"><Input type="date" min={draft.start_date || undefined} value={draft.end_date} onChange={event => setDraft({ ...draft, end_date: event.target.value })}/></FilterField>
      <Button type="submit" size="sm">查询记录</Button><Button type="button" variant="outline" size="sm" onClick={() => { setDraft(initialFilters); setFilters(initialFilters); }}>重置</Button>
    </ListToolbar></form>} pagination={<ListPagination page={paging.page} pageSize={paging.pageSize} total={total} hasPrevious={paging.hasPrevious} hasNext={total !== undefined && paging.page * paging.pageSize < total} loading={read.loading} onPageChange={paging.goToPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onNext={paging.next}/> }>
      {read.error && <p role="alert" className="text-sm text-destructive">核验记录加载失败：{read.error}</p>}
      <DataTable columns={prefs.visibleColumns} columnEditor={prefs.editor} sizing={prefs.sizing} rows={rows(read.data?.items)} rowKey={row => str(row.id)} rowOffset={(paging.page - 1) * paging.pageSize} loading={read.loading && !read.data && <ListLoading/>} empty={<ListEmpty title={read.error ? '核验记录暂不可用' : Object.values(filters).some(Boolean) ? '没有匹配的核验记录' : '暂无核验记录'} description={read.error ? '可刷新记录重试，已有核验结果不会因此删除。' : '完成一次文件核验后，结论及证据将保存在这里。'}/>}/>
    </ListPage>{detail && <VerificationDetail id={detail} close={() => setDetail('')}/>}</section>;
}
function InspectionDialog({ demo, onModeLockChange, onClose, onComplete, onLookup }: { demo: boolean; onModeLockChange: (locked: boolean) => void; onClose: () => void; onComplete: () => void; onLookup: (id: string) => void }) {
  const { token } = useAdmin();
  const [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState<Row>();
  const [pickerKey, setPickerKey] = useState(0), [uncertain, setUncertain] = useState(false);
  const lock = useRef(false), requestId = useRef('');
  const resultTitle = useRef<HTMLHeadingElement>(null), uploadTitle = useRef<HTMLDivElement>(null);
  useEffect(() => { setResult(undefined); setError('');  }, [demo]);
  useEffect(() => { onModeLockChange(busy || uncertain); return () => onModeLockChange(false); }, [busy, uncertain, onModeLockChange]);
  useEffect(() => { if (result) { resultTitle.current?.focus(); resultTitle.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); } }, [result]);
  function resetUpload() { setResult(undefined); setFile(null); setPickerKey(key => key + 1); setError(''); requestId.current = ''; uploadTitle.current?.focus(); }
  async function inspect() {
    if (!file || lock.current) return;
    if (file.size > 5 * 1024 * 1024) { setError('请选择不超过 5 MB 的文件。'); return; }
    lock.current = true; setBusy(true); setError(''); setResult(undefined);
    requestId.current ||= crypto.randomUUID();
    try {
      const content_base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('无法读取所选文件。')); reader.readAsDataURL(file); });
      const response = await adminRequest(token, base + '/inspect', 'POST', { request_id: requestId.current, file_name: file.name, mime_type: file.type || (file.name.toLowerCase().endsWith('.json') ? 'application/json' : file.name.toLowerCase().endsWith('.png') ? 'image/png' : file.name.toLowerCase().endsWith('.txt') ? 'text/plain' : 'application/octet-stream'), content_base64 }, requestId.current);
      setResult({ ...response, id: response.verification_id || response.id, created_at: response.verified_at || response.created_at, file_name: file.name, file_size: file.size, request_id: requestId.current });
      setUncertain(false); requestId.current = ''; onComplete();
    } catch (failure) {
      const unknown = uncertain || (failure instanceof ApiError && failure.uncertain);
      setUncertain(unknown); setError((failure as Error).message);
      if (failure instanceof ApiError) { const savedId = failure.details.verification_id || object(failure.details.details).verification_id; if (savedId) { onComplete(); onLookup(requestId.current); } }
      if (!unknown) requestId.current = '';
    } finally { lock.current = false; setBusy(false); }
  }
  async function queryCurrent() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const response = await adminRequest(token, base + '/verifications?' + new URLSearchParams({ q: requestId.current, page: '1', page_size: '25' }));
      const saved = rows(response.items).find(row => row.request_id === requestId.current);
      onLookup(requestId.current); onComplete();
      if (saved && ['matched', 'unmatched', 'missing_metadata', 'invalid_file'].includes(str(saved.status))) {
        setResult(saved); setUncertain(false); requestId.current = '';
      } else setError(saved ? '本次核验尚未完成，可沿用原请求重试。' : '暂未查到本次请求记录，请稍后核实或沿用原请求重试。');
    } catch (failure) { setError((failure as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  return <GuardedDialog title="发起文件核验" description="选择文件核验，结果会保存到核验记录。" wide scrollBody initialFocus="title" dirty={!!file && !result} busy={busy || uncertain} onClose={onClose} footer={result && !busy && !uncertain && <Button onClick={onClose}>完成</Button>}>
    <section aria-label="核验文件选择" className="grid gap-4"><div ref={uploadTitle} tabIndex={-1}></div><p className="text-sm text-muted-foreground">解析标识并核对当前权限范围内的留存记录。每次核验都会保存独立记录，同一文件可以多次核验。</p>
      <form className="admin-form grid gap-4" onSubmit={event => { event.preventDefault(); void inspect(); }}><div className="admin-form-field"><label htmlFor="provenance-file">核验文件<span className="mt-1 block text-xs text-muted-foreground">文本溯源 JSON、PNG 或 UTF-8 原文 TXT，最大 5 MB。TXT 仅核对历史内容，不验证生成标识。</span></label><div className="grid gap-2"><Input accept=".json,.png,.txt,application/json,image/png,text/plain" key={pickerKey} id="provenance-file" type="file" disabled={busy || uncertain} onChange={event => { setFile(event.target.files?.[0] || null); setResult(undefined); setError(''); requestId.current = ''; }}/>{file && <Button type="button" variant="ghost" size="sm" className="w-fit" disabled={busy || uncertain} onClick={resetUpload}>清除文件</Button>}</div></div><Button className="w-fit justify-self-end" type="submit" disabled={!file || busy}>{busy ? '正在核验并保存…' : uncertain ? '重试本次核验' : result && file ? '再次核验此文件' : '开始核验'}</Button></form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{uncertain && <div className="grid gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm"><p>本次请求结果尚未确认，请先刷新核验记录核实；重试会沿用同一请求编号，不会另建一次核验。</p><p className="break-all font-mono text-xs">请求编号：{requestId.current}</p><Button variant="outline" size="sm" className="w-fit" disabled={busy} onClick={() => void queryCurrent()}>查询本次请求记录</Button></div>}
    </section>
    {result && <section aria-labelledby="verification-current-title" aria-label="核验结果" className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="verification-current-title" ref={resultTitle} tabIndex={-1} className="text-lg font-semibold focus:outline-none">本次核验结果</h2><div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy || uncertain} onClick={resetUpload}>继续核验其他文件</Button></div></div><VerificationBody record={result}/></section>}
    </GuardedDialog>;
}

export function InspectionPage({ demo, onModeLockChange }: { demo: boolean; onModeLockChange: (locked: boolean) => void }) {
  const [open, setOpen] = useState(false), [historyVersion, setHistoryVersion] = useState(0), [lookup, setLookup] = useState('');
  return <><VerificationHistory demo={demo} version={historyVersion} lookup={lookup} onStart={() => setOpen(true)}/>{open && <InspectionDialog demo={demo} onModeLockChange={onModeLockChange} onClose={() => setOpen(false)} onComplete={() => setHistoryVersion(version => version + 1)} onLookup={setLookup}/>}</>;
}
