import { RequestNotification } from "../../shared/lists/request-notification";
import { useListRead } from '../../infra/list-read';
import { PromptVersionDiff } from './version-diff';
import { useTableColumns } from "@/lib/table-columns";
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DataTable, ListPage, SelectControl, type DataColumn } from '@xinyuzhou/admin-ui';
import { useAdmin } from '../../auth/session';
import { apiPath, type Row } from '../../infra/api';
import { ApiError, isPromptResultUnknown, createPromptClient, downloadPromptFile, type PromptClient } from './api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { GuardedDialog } from '@/components/shared/dialog';
import { useCloseGuard } from '@/components/shared/use-close-guard';
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { ListPagination, useUrlNumberedPaging } from '../../shared/lists/list-pagination';
import { useQuery } from '../../infra/query';
import { DeferredLoading } from '@xinyuzhou/admin-ui';
import { ListEmpty } from '../../shared/lists/list-layout';
import { date as displayChinaTime } from '../workflows/shared';
import { validatePrompt } from '../../../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs';
import { ContentEditor, PromptPreview, type SampleValues } from './content-editor';
import { emptyContent, sectionChanges, samePromptData as same, type PromptContent } from './editor-model';
import { TagFilter } from './tag-filter';
import { ArchivePromptDialog,PublishedPromptDialog } from './list-actions';
import { PromptTags, TagEditor,type TagOption } from './tag-editor';
import { newTagDraft, tagDraftError, withPendingTag, type TagDraft } from './tag-model';
import './prompts.css';
import { PromptAccessDialog } from './access-dialog';
import { PromptTestDialog } from './test-dialog';

type Metadata = { name: string; purpose: string; tags: string[]; tag_colors?: Record<string,string>; visibility: 'private' | 'public' };
type Prompt = Metadata & { id: string; owner_id: string | null; archived: boolean; revision: number; updated_at: string; latest_version: number | null; editable: boolean; content?: PromptContent };
type Version = Metadata & { version: number; published_at: string; note: string; checksum: string; renderer_version: string; content: PromptContent };
type Detail = Prompt & { content: PromptContent };
type Operation = { operation_id: string; status: string; version?: number };
type Results = { items: Prompt[]; total: number; page: number; page_size: number; tag_options?:string[] };
const metadataOf = (p: Metadata): Metadata => ({ name: p.name, purpose: p.purpose, tags: p.tags, tag_colors:p.tag_colors??{}, visibility: p.visibility });
const pathFor = (id: string) => '/prompts/' + encodeURIComponent(id);

export { canManagePrompts } from './access';
import { canManagePrompts } from './access';

function parseTags(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const tags: unknown = JSON.parse(value);
    return Array.isArray(tags) && tags.every(tag => typeof tag === 'string') ? tags : [];
  } catch {
    return [];
  }
}

export function PromptsPage() {
  const { token, profile } = useAdmin();
  const platform = useMemo(() => token ? createPromptClient(token) : null, [token]);
  const enabled = !!platform && canManagePrompts(profile);
  // Filters and page live in the URL; the search box commits after a short pause instead of on every keystroke.
  const [route, patchRoute] = useQuery();
  const paging = useUrlNumberedPaging(route, patchRoute);
  const query = route.q || '', ownership = ['own', 'public'].includes(route.ownership) ? route.ownership : 'all';
  const status = ['archived', 'all'].includes(route.status) ? route.status : 'active';
  const selectedTags = parseTags(route.tags);
  const [draft, setDraft] = useState(query);
  useEffect(() => { setDraft(current => current.trim() === query ? current : query); }, [query]);
  useEffect(() => {
    if (draft.trim() === query) return;
    const timer = setTimeout(() => patchRoute({ q: draft.trim() || undefined, ...paging.reset }), 300);
    return () => clearTimeout(timer);
  }, [draft, query]);
  const setOwnership = (value: string) => patchRoute({ ownership: value === 'all' ? undefined : value, ...paging.reset });
  const setStatus = (value: string) => patchRoute({ status: value === 'active' ? undefined : value, ...paging.reset });
  const setSelectedTags = (tags: string[]) => patchRoute({ tags: tags.length ? JSON.stringify(tags) : undefined, ...paging.reset });
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string | null>(null), [create, setCreate] = useState(false);
  const [editSelected,setEditSelected]=useState(false),[rowAction,setRowAction]=useState<{prompt:Prompt;kind:'export'|'access'|'archive'}|null>(null);
  function openWorkspace(id:string,edit=false){setEditSelected(edit);setSelected(id);}
  const params = new URLSearchParams({ q: query, ownership, status, page: String(paging.page), page_size: String(paging.pageSize) });
  if (selectedTags.length) params.set('tags', JSON.stringify(selectedTags));
  const { data: results, error, loading: busy } = useListRead<Results>(token, apiPath('product/prompts', params), reload, enabled);
  const activeWorkspace = enabled && selected && platform ? <PromptWorkspace key={selected} id={selected} client={platform} root={profile.role === 'superadmin'} startEditing={editSelected} close={() => { setSelected(null); setReload(v => v + 1); }} /> : null;
  const columns: DataColumn<Prompt>[] = [
    { id: 'name', header: '方案名称', cell: p => <button className="text-start font-medium text-primary underline-offset-4 hover:underline" onClick={() => openWorkspace(p.id)}>{p.name}</button> },
    { id: 'purpose', header: '用途', cell: p => <span className="block max-w-72 truncate" title={p.purpose}>{p.purpose || '—'}</span> },
    { id: 'owner', header: '归属', cell: p => p.owner_id === null ? '平台' : '租户：' + p.owner_id },
    { id: 'tags', header: '标签', cell: p => <PromptTags tags={p.tags} colors={p.tag_colors} /> },
    { id: 'updated', header: '草稿更新时间', cell: p => displayChinaTime(p.updated_at) },
    { id: 'version', header: '最新已发布版本', cell: p => <Badge tone={p.latest_version ? 'info' : 'neutral'}>{p.latest_version ? `v${p.latest_version}` : '尚未发布'}</Badge> },
    { id: 'status', header: '状态', cell: p => <Badge tone={p.archived ? 'neutral' : 'success'}>{p.archived ? '已归档' : '使用中'}</Badge> },
    { id: 'actions', header: '操作', cell: p => {
      const canManage=p.editable||(p.archived&&(profile.role==='superadmin'?p.owner_id===null:p.owner_id===(profile.tenant_id||profile.id)));
      return <div className="flex items-center gap-0.5 whitespace-nowrap"><Button variant="ghost" size="sm" className="px-2" onClick={()=>openWorkspace(p.id,p.editable&&!p.archived)}>{p.editable&&!p.archived?'编辑':'查看方案'}</Button><Button variant="ghost" size="sm" className="px-2" disabled={!p.latest_version} title={!p.latest_version?'尚无已发布版本':undefined} onClick={()=>setRowAction({prompt:p,kind:'export'})}>导出</Button><Button variant="ghost" size="sm" className="px-2" disabled={!p.latest_version||profile.role!=='superadmin'} title={!p.latest_version?'尚无已发布版本':profile.role!=='superadmin'?'仅平台超级管理员可配置第三方读取':undefined} onClick={()=>setRowAction({prompt:p,kind:'access'})}>第三方读取</Button><Button variant="ghost" size="sm" className="px-2" disabled={!canManage} onClick={()=>setRowAction({prompt:p,kind:'archive'})}>{p.archived?'恢复':'删除'}</Button></div>;
    } },
  ];
  const columnPrefs = useTableColumns("business", "prompts", columns);
  if (activeWorkspace) return activeWorkspace;
  return <section className="prompt-page grid min-w-0 gap-4"><ListPage label="提示词方案"
    filters={enabled ? <ListToolbar actions={<Button disabled={!enabled} onClick={() => setCreate(true)}>创建方案</Button>} embedded loading={busy} refresh={() => setReload(v => v + 1)}><Input aria-label="搜索提示词方案" placeholder="搜索名称、用途或标签" value={draft} onChange={e => setDraft(e.target.value)} className="w-72 max-w-full" /><TagFilter options={results?.tag_options??[]} value={selectedTags} onChange={setSelectedTags} /><SelectControl aria-label="归属筛选" className="w-36 min-w-0" value={ownership} onValueChange={setOwnership}><option value="all">全部归属</option><option value="own">我的方案</option><option value="public">平台方案</option></SelectControl><SelectControl aria-label="归档筛选" className="w-32 min-w-0" value={status} onValueChange={setStatus}><option value="active">使用中</option><option value="archived">已归档</option><option value="all">全部状态</option></SelectControl></ListToolbar> : <div className="flex flex-wrap justify-end gap-2"><Button disabled>创建方案</Button></div>}
    pagination={enabled && <ListPagination page={paging.page} pageSize={paging.pageSize} total={results?.total} hasNext={!!results && paging.page * paging.pageSize < results.total} loading={busy} onPageChange={paging.goToPage} onPageSizeChange={paging.setPageSize} onFirst={paging.first} onPrevious={paging.previous} onNext={paging.next} hasPrevious={paging.page > 1} />}>
    {!enabled ? <ListEmpty title={!token ? "登录后管理提示词方案" : "当前身份无权管理提示词方案"} description={!token ? "请使用有权限的业务管理会话登录。" : "提示词方案需要平台超级管理员、有效租户代理商，或已获提示词管理权限的租户管理员身份。"} /> : <><RequestNotification message={error} retained={!!results} onRetry={()=>setReload(v=>v+1)}/>{busy && results && <p role="status" className="mb-2 text-xs text-muted-foreground">正在刷新方案列表…</p>}<DataTable columnEditor={columnPrefs.editor} columns={columnPrefs.visibleColumns} sizing={columnPrefs.sizing} rowOffset={(paging.page - 1) * paging.pageSize} rows={results?.items ?? []} rowKey={p => p.id} loading={busy && !results && <DeferredLoading><p role="status">正在加载提示词方案…</p></DeferredLoading>} empty={!error && <ListEmpty title={query || selectedTags.length || ownership !== 'all' ? '没有符合条件的方案' : '暂无提示词方案'} description="可调整筛选或创建新方案。" />} /></>}
  </ListPage>{rowAction&&platform&&(rowAction.kind==='archive'?<ArchivePromptDialog client={platform} prompt={rowAction.prompt} onClose={()=>{setRowAction(null);setReload(n=>n+1);}} onComplete={()=>{setRowAction(null);setReload(n=>n+1);}}/>:rowAction.prompt.latest_version&&<PublishedPromptDialog client={platform} id={rowAction.prompt.id} name={rowAction.prompt.name} version={rowAction.prompt.latest_version} actor={String(profile.id)} action={rowAction.kind} onClose={()=>setRowAction(null)}/>)}{enabled && create && platform && <CreatePrompt client={platform} root={profile.role === 'superadmin'} close={() => setCreate(false)} created={id => { setCreate(false); setSelected(id); }} />}</section>;
}

function MetadataForm({ client,value, onChange, tagDraft, onTagDraft, root, disabled = false }: { client:PromptClient;value: Metadata; onChange: (value: Metadata) => void; tagDraft:TagDraft; onTagDraft:(draft:TagDraft)=>void; root: boolean; disabled?: boolean }) {
  const [options,setOptions]=useState<TagOption[]>([]),[loading,setLoading]=useState(true),[tagLoadError,setTagLoadError]=useState(''),[reload,setReload]=useState(0);
  useEffect(()=>{const ctl=new AbortController();setLoading(true);setTagLoadError('');void client.request<{items:TagOption[]}>('/prompts/tags',undefined,ctl.signal).then(data=>{if(!ctl.signal.aborted)setOptions(data.items);}).catch((e:Error)=>{if(!ctl.signal.aborted)setTagLoadError(e.message);}).finally(()=>{if(!ctl.signal.aborted)setLoading(false);});return()=>ctl.abort();},[client,reload]);
  return <fieldset disabled={disabled} className="admin-form grid gap-3"><label className="admin-form-field"><span>方案名称</span><Input value={value.name} onChange={e => onChange({ ...value, name: e.target.value })} /></label><label className="admin-form-field"><span>用途</span><Textarea rows={2} value={value.purpose} onChange={e => onChange({ ...value, purpose: e.target.value })} /></label><div className="admin-form-field"><span>标签</span><TagEditor value={value} onChange={tags=>onChange({...value,...tags})} draft={tagDraft} onDraft={onTagDraft} disabled={disabled} options={options} loading={loading}/>{tagLoadError&&<div role="alert" className="text-xs text-destructive">已有标签读取失败：{tagLoadError}<Button type="button" size="sm" variant="link" disabled={disabled} onClick={()=>setReload(n=>n+1)}>重试</Button></div>}</div>{root && <label className="admin-form-field"><span>发布可见范围<span className="block text-xs text-muted-foreground">随版本冻结；私有不会撤销已公开的历史版本。</span></span><SelectControl value={value.visibility} onValueChange={v => onChange({ ...value, visibility: v as Metadata['visibility'] })}><option value="private">私有（仅超级管理员）</option><option value="public">公开（已发布版本对租户可见）</option></SelectControl></label>}</fieldset>;
}
function CreatePrompt({ client, root, close, created, copyId, initialName = '' }: { client: PromptClient; root: boolean; close: () => void; created: (id: string) => void; copyId?: string; initialName?: string }) {
  const initial: Metadata = { name: initialName, purpose: '', tags: [], tag_colors:{}, visibility: 'private' };
  const [value, setValue] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState(''), [uncertain, setUncertain] = useState(false);
  const [tagDraft,setTagDraft]=useState<TagDraft>(newTagDraft);
  const pendingMetadata=withPendingTag(value,tagDraft);
  const tagError=tagDraftError(value,tagDraft);
  const [candidates, setCandidates] = useState<Prompt[] | null>(null);
  async function verify() { setBusy(true); setError(''); try { const result = await client.request<Results>(apiPath('/prompts', { q: value.name, ownership: 'own', status: 'all', page: '1', page_size: '50' })); setCandidates(result.items.filter(p => p.name === value.name)); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  async function save() {
    setBusy(true); setError('');
    try { const result = await client.request<Detail>(copyId ? pathFor(copyId) + '/copy' : '/prompts', copyId ? { name: value.name } : { ...pendingMetadata, content: emptyContent() }); created(result.id); }
    catch (e) { setError((e as Error).message); if (isPromptResultUnknown(e)) setUncertain(true); }
    finally { setBusy(false); }
  }
  return <GuardedDialog title={copyId ? "复制为我的方案" : "创建提示词方案"} dirty={!same(pendingMetadata, initial)} busy={busy || uncertain} onClose={close} wide footer={<Button disabled={busy || uncertain || !value.name.trim() || !!tagError} onClick={() => void save()}>{busy ? '正在创建…' : copyId ? '确认复制方案' : '创建方案'}</Button>}>{copyId ? <label className="admin-form-field"><span>副本名称</span><Input disabled={busy || uncertain} value={value.name} onChange={e => setValue({ ...value, name: e.target.value })} /></label> : <MetadataForm client={client} value={value} onChange={setValue} tagDraft={tagDraft} onTagDraft={setTagDraft} root={root} disabled={busy || uncertain} />}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}{uncertain && <div className="grid gap-2 text-sm"><p role="status">创建结果未确认。请读取方案列表核对，避免重复创建。</p><Button variant="outline" disabled={busy} onClick={() => void verify()}>核实创建结果</Button>{candidates && (candidates.length ? candidates.map(p => <div key={p.id} className="rounded border p-2"><p>{p.name} · {p.id} · {displayChinaTime(p.updated_at)}</p><Button variant="outline" onClick={() => created(p.id)}>确认是该方案并进入</Button></div>) : <p>尚未查到同名方案，请稍后继续核实；不会自动重新创建。</p>)}</div>}</GuardedDialog>;
}

function PromptWorkspace({ id, client, root, close,startEditing=false }: { startEditing?:boolean;id: string; client: PromptClient; root: boolean; close: () => void }) {
  const { profile } = useAdmin();
  const clientOwner = profile.role === 'superadmin' ? null : profile.tenant_id || profile.id;
  const path = pathFor(id);
  const [saved, setSaved] = useState<Detail | null>(null), [content, setContent] = useState<PromptContent>(emptyContent), [metadata, setMetadata] = useState<Metadata>({ name: '', purpose: '', tags: [], tag_colors:{}, visibility: 'private' });
  const [values, setValues] = useState<SampleValues>({}), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [conflict, setConflict] = useState<Detail | null>(null);
  const [activity, setActivity] = useState('');
  const [tab, setTab] = useState('edit'), [versions, setVersions] = useState<Version[]>([]), [version, setVersion] = useState<Version | null>(null), [compareVersion, setCompareVersion] = useState('draft');
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [versionTab, setVersionTab] = useState('prompt');
  const [readAccess,setReadAccess] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false), [testOpen, setTestOpen] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false), [publishOpen, setPublishOpen] = useState(false), [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<'archive' | 'restore' | 'restore-version' | null>(null);
  const [publishRetryAllowed, setPublishRetryAllowed] = useState(false);
  const operationKey = `business-prompt-publish:${profile.id}:${clientOwner}:${id}`;
  const [pendingPublish, setPendingPublish] = useState<{ operation_id: string; revision: number; note: string } | null>(() => { const raw = sessionStorage.getItem(operationKey); return raw ? JSON.parse(raw) : null; }), [unknownWrite, setUnknownWrite] = useState<'save' | 'archive' | 'restore' | 'restore-version' | null>(null);
  const dirty = !!saved && (!same(content, saved.content) || !same(metadata, metadataOf(saved)));
  const locked = busy || !!pendingPublish || !!unknownWrite;
  const readonly = !saved?.editable || saved.archived || locked;
  const guard = useCloseGuard(close, dirty, locked);
  function accept(result: Detail) { setSaved(result); setContent(result.content ?? emptyContent()); setMetadata(metadataOf(result)); setConflict(null); }
  useEffect(() => {
    const ctl = new AbortController();
    void (async () => {
      try {
        const result = await client.request<Detail>(path, undefined, ctl.signal);
        if (ctl.signal.aborted) return;
        accept(result);
        if (result.latest_version) {
          if(!startEditing)setTab('versions');
          const history = await client.request<{ items: Version[] }>(path + '/versions', undefined, ctl.signal);
          if (!ctl.signal.aborted) { setVersions(history.items); setVersion(history.items[0] ?? null); }
        }
      } catch (e) { if (!ctl.signal.aborted) setError((e as Error).message); }
    })();
    return () => ctl.abort();
  }, [client, path,startEditing]);
  async function loadVersions() { const result = await client.request<{ items: Version[] }>(path + '/versions'); setVersions(result.items); }
  async function run(task: () => Promise<void>, label = '正在处理…') { setBusy(true); setActivity(label); setError(''); setNotice(''); try { await task(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); setActivity(''); } }
  async function save() {
    if (!saved) return;
    await run(async () => {
      try { const result = await client.request<Detail>(path + '/save', { revision: saved.revision, ...metadata, content }); accept(result); toast.success('草稿已保存。发布仍需通过完整校验。'); }
      catch (e) { if (e instanceof ApiError && e.status === 409) setConflict(await client.request<Detail>(path)); if (isPromptResultUnknown(e)) setUnknownWrite('save'); throw e; }
    }, '正在保存草稿…');
  }
  async function publish() {
    if (!saved) return;
    let revision = saved.revision;
    if (!pendingPublish && dirty) {
      setBusy(true); setActivity('正在保存草稿…'); setError('');
      try { const result = await client.request<Detail>(path + '/save', { revision, ...metadata, content }); accept(result); revision = result.revision; }
      catch (e) { if (e instanceof ApiError && e.status === 409) setConflict(await client.request<Detail>(path)); if (isPromptResultUnknown(e)) { setUnknownWrite('save'); setPublishOpen(false); } setError((e as Error).message); setBusy(false); return; }
      setBusy(false);
    }
    const operation = pendingPublish ?? { operation_id: crypto.randomUUID(), revision, note };
    sessionStorage.setItem(operationKey, JSON.stringify(operation)); setPendingPublish(operation); setPublishRetryAllowed(false); setPublishOpen(false);
    await run(async () => {
      try { const result = await client.request<Operation>(path + '/publish', operation); sessionStorage.removeItem(operationKey); setPendingPublish(null); setNotice(`新版本 v${result.version} 已保存。`); const history = await client.request<{ items: Version[] }>(path + '/versions'); setVersions(history.items); setVersion(history.items.find(v => v.version === result.version) ?? null); const detail = await client.request<Detail>(path); setSaved(detail); setTab('versions'); setNote(''); }
      catch (e) { if (!(isPromptResultUnknown(e))) { sessionStorage.removeItem(operationKey); setPendingPublish(null); } throw e; }
    }, '正在保存新版本…');
  }
  async function reconcilePublish() {
    if (!pendingPublish) return;
    await run(async () => {
      try {
        const result = await client.request<Operation>(path + '/operations/' + encodeURIComponent(pendingPublish.operation_id));
        if (result.status === 'succeeded') { sessionStorage.removeItem(operationKey); setPendingPublish(null); setNotice(`已核实：库内版本 v${result.version} 已发布。`); setSaved(await client.request<Detail>(path)); await loadVersions(); }
        else setNotice('该次发布尚未确认完成，请保留操作编号继续核实。');
      } catch (e) { if (e instanceof ApiError && e.status === 404) { setPublishRetryAllowed(true); setNotice('尚未查到操作记录。可使用同一操作编号重试，不能发起新编号。'); } else throw e; }
    });
  }
  async function mutate(action: 'archive' | 'restore' | 'restore-version') {
    if (!saved) return;
    setConfirm(null);
    await run(async () => {
      try { const result = await client.request<Detail>(path + '/' + action, { revision: saved.revision, ...(action === 'restore-version' ? { version: version?.version } : {}) }); accept(result); if (action === 'restore-version') setTab('edit'); setNotice(action === 'restore-version' ? '历史内容已复制到当前草稿；旧版本保持不变。' : action === 'archive' ? '方案已归档，内容只读。' : '方案已恢复。'); }
      catch (e) { if (isPromptResultUnknown(e)) setUnknownWrite(action); if (e instanceof ApiError && e.status === 409) setConflict(await client.request<Detail>(path)); throw e; }
    }, action === 'archive' ? '正在归档方案…' : action === 'restore' ? '正在恢复方案…' : '正在读取历史版本…');
  }
  async function download(format: 'markdown' | 'xml', mode: 'template' | 'filled') {
    if (!version) return;
    await run(()=>downloadPromptFile(client,id,version.version,format,mode,values), '正在导出文件…');
  }
  if (!saved) return <div className="grid gap-3"><Button variant="outline" onClick={close}>返回方案列表</Button>{error ? <p role="alert">{error}</p> : <DeferredLoading><p role="status">正在加载方案…</p></DeferredLoading>}</div>;
  const issues = validatePrompt(content);
  const comparison = compareVersion === 'draft' ? content : versions.find(v => String(v.version) === compareVersion)?.content;
  return <section className="prompt-page grid min-w-0 gap-4">
    <header className="prompt-workspace-header">
      <div className="flex min-w-0 flex-wrap items-center gap-3"><Button size="sm" variant="ghost" disabled={locked} onClick={guard.requestClose}>返回列表</Button><Button size="sm" variant="ghost" aria-expanded={!railCollapsed} onClick={() => setRailCollapsed(value => !value)}>{railCollapsed ? '显示版本' : '隐藏版本'}</Button><h2 className="truncate text-xl font-semibold">{metadata.name}</h2><span className="prompt-status">{saved.owner_id === null ? `平台方案 · 发布范围：${metadata.visibility === 'public' ? '公开' : '私有'}` : '租户：' + saved.owner_id}</span>{saved.archived ? <span className="prompt-status">已归档</span> : dirty ? <span className="prompt-status">有未保存修改</span> : tab === 'edit' && <span className="prompt-status">草稿已保存</span>}</div>
      <div className="flex flex-wrap items-center gap-2">{tab === 'edit' && <><Button size="sm" variant="outline" disabled={readonly || !dirty} onClick={() => void save()}>{busy && activity === '正在保存草稿…' ? '正在保存…' : '保存草稿'}</Button><Button size="sm" disabled={readonly || issues.some(i => i.severity === 'error')} onClick={() => void run(async () => { await loadVersions(); setPublishOpen(true); }, '正在读取版本…')}>{busy && activity === '正在读取版本…' ? '正在读取版本…' : '保存新版本'}</Button></>}<DropdownMenu><DropdownMenuTrigger asChild><Button size="sm" variant="ghost" disabled={locked}>更多</Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem disabled={readonly} onSelect={() => setMetadataOpen(true)}>方案信息</DropdownMenuItem><DropdownMenuItem disabled={locked || dirty} onSelect={() => setCopyOpen(true)}>复制为我的方案</DropdownMenuItem>{(saved.editable || (saved.archived && (root || saved.owner_id === clientOwner))) && <DropdownMenuItem disabled={locked || dirty} onSelect={() => setConfirm(saved.archived ? 'restore' : 'archive')}>{saved.archived ? '恢复方案' : '归档方案'}</DropdownMenuItem>}</DropdownMenuContent></DropdownMenu></div>
    </header>
    {guard.confirmation}
    {busy && <p role="status" className="text-sm text-muted-foreground">{activity}</p>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}{notice && <p role="status" className="rounded-md border p-3 text-sm">{notice}</p>}
    {pendingPublish && <div className="grid gap-2 rounded-md border p-3 text-sm"><p>发布结果未确认。操作编号：<code className="break-all">{pendingPublish.operation_id}</code>。核实前保留当前草稿，禁止新发布。</p><div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={() => void reconcilePublish()}>核实该次发布</Button><Button variant="outline" disabled={busy || !publishRetryAllowed} onClick={() => void publish()}>同编号重试</Button></div></div>}
    {unknownWrite && <div className="grid gap-2 rounded-md border p-3 text-sm"><p>上次写入结果未确认，已保留当前输入。读取服务器草稿后比较，确认结果再继续。</p><Button disabled={busy} variant="outline" onClick={() => void run(async () => { const latest = await client.request<Detail>(path); if (unknownWrite === 'archive' ? latest.archived : unknownWrite === 'restore' ? !latest.archived : unknownWrite === 'save' && same(latest.content, content) && same(metadataOf(latest), metadata)) { accept(latest); setUnknownWrite(null); setNotice('已确认当前草稿已保存。'); } else { setConflict(latest); setNotice('服务器草稿与当前输入不同，请核对差异。'); } })}>核实服务器草稿</Button></div>}
    {conflict && <div className="grid gap-2 rounded-md border p-3 text-sm"><p role="alert">草稿已变化。当前输入保留，服务器修订 {conflict.revision}；不会自动覆盖。</p><ul>{sectionChanges(content, conflict.content).map((s, i) => <li key={i}>{s}</li>)}</ul><details><summary>查看服务器草稿及信息</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify({ ...metadataOf(conflict), content: conflict.content }, null, 2)}</pre></details><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => { setSaved(conflict); setConflict(null); setUnknownWrite(null); setNotice('已采用服务器最新修订，保留当前输入。再次保存会明确提交这些内容。'); }}>以最新修订继续当前输入</Button><Button variant="outline" onClick={() => { accept(conflict); setUnknownWrite(null); }}>采用服务器草稿并放弃当前输入</Button></div></div>}
    <div className={`prompt-workspace ${railCollapsed ? 'prompt-workspace-collapsed' : ''}`}>
      {!railCollapsed && <aside className="prompt-version-rail" aria-label="版本导航">
        <div className="flex items-center justify-between gap-2"><button type="button" className="text-sm font-medium disabled:text-muted-foreground" disabled={dirty || locked} onClick={() => void run(loadVersions, '正在读取版本…')}>版本历史</button><div className="flex gap-1"><Button size="sm" variant="outline" disabled={readonly || dirty} onClick={() => setTab('edit')}>新版本</Button></div></div>
        <button type="button" aria-label="编辑当前草稿" className={`prompt-version-item ${tab === 'edit' ? 'prompt-version-active' : ''}`} onClick={() => setTab('edit')}><span className="font-medium">编辑当前草稿</span><span className="text-xs text-muted-foreground">修订 {saved.revision}{dirty ? ' · 未保存' : ''}</span></button>
        {dirty && <p role="status" className="text-xs text-muted-foreground">保存草稿后可切换版本</p>}
        <div className="prompt-version-list">{versions.map(v => <button type="button" key={v.version} disabled={dirty || locked} className={`prompt-version-item ${tab === 'versions' && version?.version === v.version ? 'prompt-version-active' : ''}`} onClick={() => { setVersion(v); setTab('versions'); }}><span className="font-medium">v{v.version} · {displayChinaTime(v.published_at)}</span>{v.note && <span className="line-clamp-2 text-xs text-muted-foreground">{v.note}</span>}</button>)}{!versions.length && <p className="px-2 text-xs text-muted-foreground">尚无版本</p>}</div>
      </aside>}
      <div className="prompt-workspace-main">
        {tab === 'edit' && <ContentEditor content={content} onChange={setContent} readOnly={readonly} values={values} onValues={setValues} />}

      {tab === 'versions' && version && <section className="grid min-w-0 content-start gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-medium">v{version.version} · {version.note || '无提交说明'}</h3><p className="mt-1 text-xs text-muted-foreground">只读版本 · {displayChinaTime(version.published_at)}</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={locked || dirty} onClick={() => setTestOpen(true)}>测试此版本</Button><Button variant="outline" disabled={readonly || dirty} onClick={() => setConfirm('restore-version')}>基于此版本创建新版本</Button></div></div>
        <Tabs value={versionTab} onValueChange={setVersionTab}><TabsList aria-label="版本详情" className="prompt-tabs">{[['prompt', '提示词'], ['config', '配套配置'], ['diff', '版本差异']].map(([key, title]) => <TabsTrigger key={key} value={key} className="prompt-tab">{title}</TabsTrigger>)}</TabsList>
        <TabsContent value="prompt" forceMount className="data-[state=inactive]:hidden"><PromptPreview key={version.version} content={version.content} values={values} onValues={setValues} published readAccess={root ? ()=>setReadAccess(true) : undefined} busy={busy && activity === '正在导出文件…'} download={(format, mode) => void download(format, mode)} /></TabsContent>
        <TabsContent value="config" forceMount className="data-[state=inactive]:hidden"><div className="grid gap-2"><h4 className="font-medium">此版本配套 JSON</h4><pre tabIndex={0} className="overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-xs">{version.content.configText}</pre></div></TabsContent>
        <TabsContent value="diff" forceMount className="data-[state=inactive]:hidden"><div className="grid gap-3"><SelectControl aria-label="版本差异比较目标" value={compareVersion} onValueChange={setCompareVersion}><option value="draft">与当前草稿比较</option>{versions.filter(v => v.version !== version.version).map(v => <option key={v.version} value={String(v.version)}>与 v{v.version} 比较</option>)}</SelectControl>{comparison && <PromptVersionDiff before={version.content} after={comparison} beforeLabel={`v${version.version}`} afterLabel={compareVersion === 'draft' ? '当前草稿' : `v${compareVersion}`} />}</div></TabsContent></Tabs>
        <details className="text-xs text-muted-foreground"><summary>版本信息</summary><p className="mt-2 break-all">渲染规则：{version.renderer_version} · 校验值：{version.checksum}</p></details>
      </section>}
      </div>
    </div>

    {testOpen && version && <PromptTestDialog client={client} id={id} name={metadata.name} version={version.version} onClose={() => setTestOpen(false)} />}
    {readAccess && version && <PromptAccessDialog id={id} name={metadata.name} version={version.version} onClose={()=>setReadAccess(false)}/>}
    {copyOpen && <CreatePrompt client={client} root={root} copyId={id} initialName={metadata.name + ' 副本'} close={() => setCopyOpen(false)} created={() => { setCopyOpen(false); setNotice('方案副本已创建。返回列表可进入副本编辑。'); }} />}
    {metadataOpen && <MetadataDialog client={client} initial={metadata} root={root} close={() => setMetadataOpen(false)} apply={next => { setMetadata(next); setMetadataOpen(false); }} />}
    {publishOpen && <GuardedDialog title="保存新版本" description="检查变更并填写提交说明，保存后生成不可变版本。" dirty={!!note} busy={busy} wide onClose={() => { setPublishOpen(false); setNote(''); }} footer={<Button disabled={busy} onClick={() => void publish()}>{busy ? '正在保存…' : '确认保存新版本'}</Button>}><label className="admin-form-field"><span>提交说明</span><Textarea disabled={busy} placeholder="说明本次提示词的修改目的…" value={note} onChange={e => setNote(e.target.value)} /></label><div className="mt-4 grid gap-2 text-sm"><h4 className="font-medium">变更预览 · 相对最新版本</h4>{versions[0] ? <PromptVersionDiff before={versions[0].content} after={content} beforeLabel={`最新版本 v${versions[0].version}`} afterLabel="当前草稿" /> : <p>首次保存，将创建 v1。</p>}</div></GuardedDialog>}
    {confirm && <GuardedDialog title={confirm === 'archive' ? '归档方案' : confirm === 'restore' ? '恢复方案' : '基于历史版本继续编辑'} onClose={() => setConfirm(null)} busy={busy} footer={<Button disabled={busy} onClick={() => void mutate(confirm)}>{busy ? '正在处理…' : confirm === 'archive' ? '确认归档' : confirm === 'restore' ? '确认恢复' : '确认并编辑'}</Button>}><p className="text-sm">{confirm === 'archive' ? `归档「${metadata.name}」后只读，历史版本保留，可再次恢复。` : confirm === 'restore' ? `恢复「${metadata.name}」后可继续编辑。` : `将 v${version?.version} 复制到当前草稿后继续编辑，再保存为新版本。旧版本保持不变。`}</p></GuardedDialog>}
  </section>;
}

function MetadataDialog({ client,initial, root, close, apply }: { client:PromptClient;initial: Metadata; root: boolean; close: () => void; apply: (value: Metadata) => void }) {
  const [value, setValue] = useState(initial);
  const [tagDraft,setTagDraft]=useState<TagDraft>(newTagDraft);
  const pendingMetadata=withPendingTag(value,tagDraft);
  return <GuardedDialog title="方案信息" dirty={!same(pendingMetadata, initial)} onClose={close} wide footer={<Button disabled={!!tagDraftError(value,tagDraft)} onClick={() => apply(pendingMetadata)}>应用到当前草稿</Button>}><MetadataForm client={client} value={value} onChange={setValue} tagDraft={tagDraft} onTagDraft={setTagDraft} root={root} /></GuardedDialog>;
}
