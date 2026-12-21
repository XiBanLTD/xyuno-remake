import { RequestNotification } from "../../shared/lists/request-notification";
import { useEffect, useRef, useState } from 'react';
import { defaultTablePageSize, DataTable, DeferredLoading, FilterField, ListPage, SelectControl, useNumberedPaging, type DataColumn } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateRangePicker } from '@xinyuzhou/admin-ui/date-picker';
import { Badge } from '@/components/ui/badge';
import { GuardedDialog } from '@/components/shared/dialog';
import { useTableColumns } from '@/lib/table-columns';
import { useAdmin } from '../../auth/session';
import { adminRequest, ApiError, apiPath, object, rows, str, type Row } from '../../infra/api';
import { useResourceRead } from '../../infra/resource';
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { ListPagination } from '../../shared/lists/list-pagination';
import { ListEmpty, ListLoading } from '../../shared/lists/list-layout';
import { Fields, RecordBody, LabelStatus, types, value, time } from './display';

export function inspectionSource(record:Row) {
 const p=object(record.provenance);
 return p.kind==='historical_snapshot'?'历史核验记录':'文件核验';
}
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
  return <Badge tone={matched ? 'success' : record.status === 'invalid_file' ? 'danger' : 'warning'}>{conclusion(record)}</Badge>;
}
const mimeFormats:Record<string,string>={
  'application/json':'JSON',
  'application/vnd.xyuno.provenance+json':'JSON',
  'image/png':'PNG',
  'image/jpeg':'JPG',
  'audio/mpeg':'MP3',
  'text/plain':'TXT',
};
function fileFormat(record:Row) {
  const mime=str(record.mime_type).split(';')[0].trim().toLowerCase();
  if(mimeFormats[mime])return {label:mimeFormats[mime],description:`声明的 MIME 类型：${str(record.mime_type)}；不代表内容核验结论。`};
  if(mime&&mime!=='application/octet-stream')return {label:'未知',description:`声明的 MIME 类型：${str(record.mime_type)}`};
  const extension=str(record.file_name).trim().match(/\.([^.]+)$/)?.[1].toLowerCase();
  const label=extension&&['json','jpg','jpeg','png','mp3','txt'].includes(extension)?extension==='jpeg'?'JPG':extension.toUpperCase():'未知';
  return {label,description:label==='未知'?'未提供可识别的文件格式。':'按文件名后缀展示，未检测实际文件内容。'};
}
const formatTagColors:Record<string,string>={
  JPG:'border-success/30 bg-success/15 text-success',
  MP3:'border-info/30 bg-info/15 text-info',
  JSON:'border-info/30 bg-info/15 text-info',
  PNG:'border-success/30 bg-success/15 text-success',
  TXT:'border-warning/30 bg-warning/15 text-warning',
};
function FileFormatTag({record}:{record:Row}) {
  const format=fileFormat(record);
  return <Badge variant="outline" className={`h-6 min-w-12 rounded-full px-2.5 font-semibold tracking-wide ${formatTagColors[format.label]||'border-border bg-muted text-muted-foreground'}`} title={format.description}>{format.label}</Badge>;
}
function VerificationReferenceFields({record}:{record:Row}) {
  const metadata=object(record.metadata), matches=rows(record.matches);
  const parsed=record.metadata!==null&&record.metadata!==undefined;
  const metadataMissing=record.status==='invalid_file'?'文件解析失败，未取得有效溯源元数据':record.status==='processing'||record.status==='system_error'?'核验尚未完成，尚无可用解析结果':'文件未携带可识别的溯源元数据';
  const fromMetadata=(key:string)=>Object.hasOwn(metadata,key)&&metadata[key]!==null&&metadata[key]!==undefined?(metadata[key]===''?'空值（键已留存）':str(metadata[key])):parsed?'已解析的溯源元数据未提供该字段或值为空':metadataMissing;
  // Only the matched snapshots describe the generating user; the verifier is a different actor.
  const fromMatches=(keys:string[],format?:(value:string)=>string)=>{
    if(!matches.length)return '未关联当前权限范围内的生成记录，无法取得该信息';
    const values=[...new Set(matches.map(row=>keys.map(key=>row[key]).find(v=>v!==null&&v!==undefined&&v!=='' )).filter(v=>v!==undefined).map(str))];
    return values.length?values.map(v=>format?format(v):v).join('；'):'关联记录未留存该信息';
  };
  const label=fromMetadata('Label');
  const labelState=(key:string)=>{
    if(!matches.length)return '未关联生成记录，无法确认标识状态';
    const statuses=[...new Set(matches.map(row=>str(row[key])).filter(Boolean))];
    return statuses.length?<span className="inline-flex flex-wrap gap-2">{statuses.map(status=><LabelStatus key={status} status={status}/>)}</span>:'关联记录未留存标识状态，未验证';
  };
  const parsedType=record.content_hash?(['image/png','image/jpeg'].includes(str(record.mime_type))?'image':str(record.mime_type)==='audio/mpeg'?'audio':['application/json','text/plain'].includes(str(record.mime_type))?'text':''):'';
  return <section aria-label="核验信息字段" className="grid gap-2 rounded-lg border p-3 sm:p-4">
    <h4 className="text-sm font-medium">核验信息</h4>
    <Fields items={[
      ['内容属性（Label）',label==='1'?'1（AI 生成内容，文件声明）':label],
      ['生成主体',fromMetadata('ContentProducer')],
      ['算法名称',fromMatches(['algorithm_name'])],
      ['模型标识',fromMatches(['model'])],
      ['生成 ID（ProduceID）',fromMetadata('ProduceID')],
      ['内容摘要（ReservedCode1）',fromMetadata('ReservedCode1')],
      ['传播主体（ContentPropagator）',fromMetadata('ContentPropagator')],
      ['传播编号（PropagateID）',fromMetadata('PropagateID')],
      ['传播扩展（ReservedCode2）',fromMetadata('ReservedCode2')],
      ...(record.requested_produce_id?[['指定 ProduceID',record.requested_produce_id],['编号核对',record.produce_id_matches===false?'与文件标识不一致':record.produce_id_matches===true?'与文件标识一致':'文件无生成标识，无法核对声明编号']] as [string,unknown][]:[]),
      ['哈希校验值',record.content_hash?`SHA-256：${str(record.content_hash)}`:record.status==='invalid_file'?'文件解析失败，无法计算原始内容哈希':'未取得可解析的原始内容，无法计算内容哈希'],
      ['内容名称',fromMatches(['content_name'])],
      ['用户 ID',fromMatches(['user_id','account_id'])],
      ['内容类型',parsedType?`${types[parsedType]}（${parsedType}）`:fromMatches(['content_type'],v=>`${types[v]||v}（${v}）`)],
      ['用户生成关键词',fromMatches(['input_summary'])],
      ['文件格式',<FileFormatTag record={record}/>],
      ['显式标识',labelState('explicit_label_status')],
      ['隐式标识',labelState('implicit_label_status')],
      ['SHA1',record.content_sha1|| (record.status==='invalid_file'?'文件解析失败，无法取得原始内容 SHA1':'本次核验记录未留存原始内容 SHA1，无法从 SHA-256 还原')],
      ['上传文件 SHA1',record.file_sha1||'本次核验记录未留存上传文件 SHA1，历史文件字节不可用，无法补算'],
    ]}/>
    <p className="text-xs leading-5 text-muted-foreground">哈希校验值为原始内容 SHA-256。SHA1 为原始内容摘要：JSON 取封装中的 UTF-8 正文，PNG 移除 AIGC 块，JPG 移除含 AIGC 的 XMP 段，MP3 移除 AIGC 文本帧，TXT 取原始字节；上传文件 SHA1 使用完整上传字节。摘要不代表数字签名。显式、隐式标识展示关联记录的留存状态，不代表已检查当前文件的可见标识。</p>
  </section>;
}
function VerificationBody({ record }: { record: Row }) {
  return <div className="grid gap-4">
    <div className="flex flex-wrap items-center gap-3"><Conclusion record={record}/><span className="text-sm text-muted-foreground">{time(record.created_at || record.verified_at)}</span></div>
    <p className="text-sm">{record.status === 'matched' ? record.artifact_hash_matches === true ? '七键标识、内容摘要与当前可见留存记录匹配，文件字节与对应溯源文件包一致。' : '标识和内容摘要匹配，但上传文件的字节与对应溯源文件包不同；不能据此认定文件未被修改。' : record.status === 'unmatched' ? '已解析标识，但当前权限范围内没有匹配记录；请核对文件来源和生成编号。' : record.historical_content_match===true ? '原文与当前可见历史生成记录的内容摘要完全匹配；文件未含生成标识，未验证数字签名，不能据此认定可信来源。' : record.status === 'missing_metadata' ? '文件未包含可识别的溯源标识，无法关联生成记录。缺少标识不代表内容不是 AI 生成。' : record.status === 'invalid_file' ? '本次文件解析未通过，已保存核验结论；请检查格式或内容完整性后重新核验。' : record.status === 'system_error' ? '系统处理异常，本次核验未完成。此状态不代表文件核验不通过，可按原请求重试恢复。' : record.status === 'processing' ? '本次核验仍在处理中，请刷新记录核实最终结果。' : '请查看本次保存的核验依据。'}</p>
    {record.error_message && <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{str(record.error_message)}</p>}
    <VerificationReferenceFields record={record}/>
    <Fields items={[["核验编号", record.id || record.verification_id], ["记录来源", inspectionSource(record)], ["来源批次", object(record.provenance).batch], ["文件名", record.file_name], ["文件类型", <FileFormatTag record={record}/>], ["声明 MIME", record.mime_type], ["文件大小", typeof record.file_size === 'number' ? `${record.file_size.toLocaleString()} 字节` : null], ["操作者", actorName(record)], ["租户", record.tenant_id], ["请求编号", record.request_id], ["内容摘要", record.content_matches === true ? '匹配' : record.content_matches === false ? '未匹配' : '未验证'], ["成品文件字节摘要", record.artifact_hash_matches === true ? '一致' : record.artifact_hash_matches === false ? '不一致或无可比对文件包' : '未验证'], ["上传文件 SHA-256", record.file_hash || record.artifact_hash], ["内容 SHA-256", record.content_hash], ["验证说明", record.verification]]}/>
    <section className="grid gap-2"><h4 className="text-sm font-medium">解析的溯源元数据</h4>{record.metadata ? <Fields items={['Label','ContentProducer','ProduceID','ReservedCode1','ContentPropagator','PropagateID','ReservedCode2'].map(key => [key, Object.hasOwn(object(record.metadata),key)?object(record.metadata)[key]===''?'空值（键已留存）':object(record.metadata)[key]:'未留存'])}/> : <p className="text-sm text-muted-foreground">本次未解析到有效溯源元数据。</p>}</section>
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
  const read = useResourceRead(apiPath(base + '/verifications', query));
  const lastVersion = useRef(version);
  useEffect(() => { if (lastVersion.current !== version) { lastVersion.current = version; read.refresh(); } }, [version, read.refresh]);
  useEffect(() => setDetail(''), [demo]);
  useEffect(() => { if (lookup) { const next = { ...initialFilters, q: lookup }; setDraft(next); setFilters(next); } }, [lookup]);
  const total = typeof read.data?.total === 'number' ? read.data.total : undefined;
  const columns: DataColumn<Row>[] = [
    { id: 'file', header: '文件名', cell: row => <span className="block max-w-64 truncate" title={str(row.file_name)}>{value(row.file_name)}</span> },
    { id: 'file_type', header: '文件类型', cell: row => <FileFormatTag record={row}/> },
    { id: 'source', header: '记录来源', cell: row => inspectionSource(row) },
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
      <DateRangePicker label="核验日期" value={{ from: draft.start_date, to: draft.end_date }} onChange={next => setDraft({ ...draft, start_date: next.from, end_date: next.to })}/>
      <Button type="submit" size="sm">查询记录</Button><Button type="button" variant="outline" size="sm" onClick={() => { setDraft(initialFilters); setFilters(initialFilters); }}>重置</Button>
    </ListToolbar></form>} pagination={(!read.error||!!read.data)&&<ListPagination page={paging.page} pageSize={paging.pageSize} total={total} hasPrevious={paging.hasPrevious} hasNext={total !== undefined && paging.page * paging.pageSize < total} loading={read.loading} onPageChange={paging.goToPage} onPageSizeChange={paging.setPageSize} onPrevious={paging.previous} onNext={paging.next}/> }>
      <RequestNotification title={read.data ? '核验记录刷新失败' : '核验记录加载失败'} message={read.error} retained={!!read.data} onRetry={read.refresh}/>
      {(!read.error || !!read.data) && <DataTable columns={prefs.visibleColumns} columnEditor={prefs.editor} sizing={prefs.sizing} rows={rows(read.data?.items)} rowKey={row => str(row.id)} rowOffset={(paging.page - 1) * paging.pageSize} loading={read.loading && !read.data && <ListLoading/>} empty={!read.error&&<ListEmpty title={Object.values(filters).some(Boolean) ? '没有匹配的核验记录' : '暂无核验记录'} description={Object.values(filters).some(Boolean) ? '请调整筛选条件后重试。' : '完成一次文件核验后，结论及证据将保存在这里。'}
        action={Object.values(filters).some(Boolean) ? <Button type="button" variant="outline" onClick={() => { setDraft(initialFilters); setFilters(initialFilters); }}>清除筛选</Button> : <Button type="button" onClick={onStart}>发起文件核验</Button>}/>}/>}
    </ListPage>{detail && <VerificationDetail id={detail} close={() => setDetail('')}/>}</section>;
}
function InspectionDialog({ demo, onModeLockChange, onClose, onComplete, onLookup }: { demo: boolean; onModeLockChange: (locked: boolean) => void; onClose: () => void; onComplete: () => void; onLookup: (id: string) => void }) {
  const { token } = useAdmin();
  const [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState<Row>();
  const [produceId,setProduceId]=useState('');
  const [pickerKey, setPickerKey] = useState(0), [uncertain, setUncertain] = useState(false);
  const lock = useRef(false), requestId = useRef('');
  const resultBody = useRef<HTMLElement>(null), uploadTitle = useRef<HTMLDivElement>(null);
  useEffect(() => { setResult(undefined); setError('');  }, [demo]);
  useEffect(() => { onModeLockChange(busy || uncertain); return () => onModeLockChange(false); }, [busy, uncertain, onModeLockChange]);
  useEffect(() => { if (result) { resultBody.current?.focus(); resultBody.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); } }, [result]);
  function resetUpload() { setResult(undefined); setFile(null); setPickerKey(key => key + 1); setError(''); requestId.current = ''; uploadTitle.current?.focus(); }
  async function inspect() {
    if (!file || lock.current) return;
    if (file.size > 5 * 1024 * 1024) { setError('请选择不超过 5 MB 的文件。'); return; }
    lock.current = true; setBusy(true); setError(''); setResult(undefined);
    requestId.current ||= crypto.randomUUID();
    try {
      const content_base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('无法读取所选文件。')); reader.readAsDataURL(file); });
      const response = await adminRequest(token, base + '/inspect', 'POST', { request_id: requestId.current, file_name: file.name, mime_type: file.type || (file.name.toLowerCase().endsWith('.json') ? 'application/json' : file.name.toLowerCase().endsWith('.png') ? 'image/png' : /\.jpe?g$/i.test(file.name)?'image/jpeg':file.name.toLowerCase().endsWith('.mp3')?'audio/mpeg':file.name.toLowerCase().endsWith('.txt') ? 'text/plain' : 'application/octet-stream'), content_base64, ...(produceId.trim()?{produce_id:produceId.trim()}:{}) }, requestId.current);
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
      const response = await adminRequest(token, apiPath(base + '/verifications', { q: requestId.current, page: '1', page_size: '25' }));
      const saved = rows(response.items).find(row => row.request_id === requestId.current);
      onLookup(requestId.current); onComplete();
      if (saved && ['matched', 'unmatched', 'missing_metadata', 'invalid_file'].includes(str(saved.status))) {
        setResult(saved); setUncertain(false); requestId.current = '';
      } else setError(saved ? '本次核验尚未完成，可沿用原请求重试。' : '暂未查到本次请求记录，请稍后核实或沿用原请求重试。');
    } catch (failure) { setError((failure as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  return <GuardedDialog title={result ? "核验结果" : "发起文件核验"} className="w-[calc(100%_-_2rem)] sm:w-full" description={result ? undefined : "核对文件标识与留存记录，结果会保存到核验记录。"} wide scrollBody initialFocus="title" dirty={(!!file || !!produceId.trim()) && !result} busy={busy || uncertain} onClose={onClose} showCloseButton={!result} footer={<>
    {!result && <Button type="submit" form="provenance-inspection-form" disabled={!file || busy}>{busy ? '正在核验并保存…' : uncertain ? '重试本次核验' : '开始核验'}</Button>}
    {result && !busy && !uncertain && <Button onClick={onClose}>完成</Button>}
  </>}>
    {!result && <section aria-label="核验文件选择" className="grid gap-3">
      <form id="provenance-inspection-form" className="admin-form rounded-lg border bg-muted/20 p-3 [--admin-form-label-width:6rem]" onSubmit={event => { event.preventDefault(); void inspect(); }}>
        <div ref={uploadTitle} tabIndex={-1} className="admin-form-field focus:outline-none">
          <label htmlFor="provenance-file">核验文件</label>
          <div className="grid min-w-0 gap-2">
            <div className="flex min-w-0 flex-wrap items-start gap-2">
              <Input className="flex-1" accept=".json,.jpg,.jpeg,.png,.mp3,.txt,application/json,image/jpeg,image/png,audio/mpeg,text/plain" key={pickerKey} id="provenance-file" type="file" aria-describedby="provenance-file-help" disabled={busy || uncertain} onChange={event => { setFile(event.target.files?.[0] || null); setResult(undefined); setError(''); requestId.current = ''; }}/>
              {file && <Button type="button" variant="ghost" size="sm" disabled={busy || uncertain} onClick={resetUpload}>清除文件</Button>}
            </div>
            <p id="provenance-file-help" className="text-xs leading-5 text-muted-foreground">JSON、JPG、PNG、MP3 或 UTF-8 TXT，最大 5 MB。<br/>JPG 读取 XMP，MP3 读取 ID3v2.3/2.4 的 AIGC 文本帧；TXT 核对历史原文字节。</p>
          </div>
        </div>
        <div className="admin-form-field"><label htmlFor="provenance-produce-id">ProduceID（可选）</label><div className="grid gap-1"><Input id="provenance-produce-id" maxLength={160} value={produceId} disabled={busy||uncertain} placeholder="输入需要核对的生成编号" onChange={event=>{setProduceId(event.target.value);requestId.current='';}}/><p className="text-xs text-muted-foreground">填写后同时核对文件声明编号；不替代文件内的生成标识。</p></div></div>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{uncertain && <div className="grid gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm"><p>本次请求结果尚未确认，请先刷新核验记录核实；重试会沿用同一请求编号，不会另建一次核验。</p><p className="break-all font-mono text-xs">请求编号：{requestId.current}</p><Button variant="outline" size="sm" className="w-fit" disabled={busy} onClick={() => void queryCurrent()}>查询本次请求记录</Button></div>}
    </section>}
    {result && <section ref={resultBody} tabIndex={-1} aria-label="核验结果" className="grid gap-4 focus:outline-none"><VerificationBody record={result}/></section>}
    </GuardedDialog>;
}

export function InspectionPage({ demo, onModeLockChange }: { demo: boolean; onModeLockChange: (locked: boolean) => void }) {
  const [open, setOpen] = useState(false), [historyVersion, setHistoryVersion] = useState(0), [lookup, setLookup] = useState('');
  return <><VerificationHistory demo={demo} version={historyVersion} lookup={lookup} onStart={() => setOpen(true)}/>{open && <InspectionDialog demo={demo} onModeLockChange={onModeLockChange} onClose={() => setOpen(false)} onComplete={() => setHistoryVersion(version => version + 1)} onLookup={setLookup}/>}</>;
}
