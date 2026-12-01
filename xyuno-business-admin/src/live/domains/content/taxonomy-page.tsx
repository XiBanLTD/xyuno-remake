import { useEffect, useState } from 'react';
import { DataTable, DeferredLoading, ListPage, type DataColumn } from '@xinyuzhou/admin-ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/shared/ui';
import { useTableColumns } from '@/lib/table-columns';
import { adminRequest, rows, str, type Row } from '../../infra/api';
import { ActionDialog } from "../../shared/action-dialog";
import { Choice } from "../../shared/choice";
import { ListToolbar } from '../../shared/lists/list-toolbar';
import { useAdmin } from '../../auth/session';
import { taxonomyNames, taxonomyScopes, taxonomySpec, type TaxonomyKind } from './taxonomy';
export function TaxonomyPage({kind}: {kind:TaxonomyKind}) {
  const {token,profile,target} = useAdmin();
  const allowed = profile.role === 'superadmin';
  const [data,setData] = useState<Row>();
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [refresh,setRefresh] = useState(0);
  const [edit,setEdit] = useState<{row?:Row}>();
  const [q,setQ] = useState('');
  const [status,setStatus] = useState('');
  const [scope,setScope] = useState('');
  const [notice,setNotice] = useState('');
  useEffect(()=>{
    if (!allowed) return;
    let current = true;
    setLoading(true); setError('');
    void adminRequest(token,'product/taxonomy?kind='+kind).then(result=>{if(current)setData(result);})
      .catch(failure=>{if(current)setError((failure as Error).message);}).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[token,target.id,allowed,kind,refresh]);
  const terms = rows(data?.items);
  const filtered = terms.filter(row=>(!q || [row.name,...(Array.isArray(row.aliases)?row.aliases:[])].some(x=>str(x).toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()))) &&
    (!status || String(row.enabled)===status) && (!scope || row.scope===scope || scope!=='all' && row.scope==='all'));
  const columns:DataColumn<Row>[] = [
    {id:'name',header:'名称',cell:row=><span className="font-medium break-words">{str(row.name)}</span>},
    {id:'aliases',header:'历史名称 / 别名',cell:row=><span className="whitespace-normal break-words">{Array.isArray(row.aliases)&&row.aliases.length ? row.aliases.join('、') : '—'}</span>},
    {id:'scope',header:'适用作品',cell:row=>taxonomyScopes.find(([v])=>v===row.scope)?.[1] || str(row.scope)},
    {id:'enabled',header:'状态',cell:row=><Badge>{row.enabled ? '已启用' : '已停用'}</Badge>},
    {id:'create_order',header:'创建页',cell:row=>`${row.create_visible ? '展示' : '隐藏'} · 顺序 ${str(row.create_order)}`},
    {id:'discover_order',header:'发现页',cell:row=>`${row.discover_visible ? '展示' : '隐藏'} · 顺序 ${str(row.discover_order)}`},
    {id:'actions',header:'操作',fixed:true,cell:row=><Button size="sm" variant="outline" disabled={loading || !!error} onClick={()=>setEdit({row})}>编辑</Button>},
  ];
  const table=useTableColumns('business','taxonomy-'+kind,columns);
  if(!allowed) return <ListPage label={taxonomyNames[kind]}><p>仅平台超级管理员可维护此词库。</p></ListPage>;
  return <>
    <ListPage label={taxonomyNames[kind]} filters={<ListToolbar embedded loading={loading} refresh={()=>setRefresh(x=>x+1)} actions={<Button disabled={!data || loading || !!error} onClick={()=>setEdit({})}>新增{taxonomyNames[kind]}</Button>}>
      <Input aria-label="搜索词条" placeholder="搜索名称或别名" className="w-52" value={q} onChange={e=>setQ(e.target.value)}/>
      <Choice inline label="状态" value={status} options={[["","全部状态"],["true","已启用"],["false","已停用"]]} onChange={setStatus}/>
      {kind==='tag' && <Choice inline label="适用作品" value={scope} options={[["","全部作品"],...taxonomyScopes]} onChange={setScope}/>}
    </ListToolbar>}>
      {notice && <p role="status" className="text-sm text-success">{notice}</p>}
      <p className="text-sm text-muted-foreground">平台统一词库，独立控制创建页与发现页展示及顺序。停用不移除已有作品中的分类或标签。</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {loading && <DeferredLoading><p role="status" className="text-sm text-muted-foreground">正在读取词库…</p></DeferredLoading>}
      {data && <><DataTable rowOffset={0} rows={filtered} rowKey={row=>str(row.id)} columns={table.visibleColumns} sizing={table.sizing} columnEditor={table.editor} tableLabel={taxonomyNames[kind]} empty={terms.length ? '没有匹配的词条。' : '暂无词条。'}/><p className="text-sm text-muted-foreground">显示 {filtered.length} / {terms.length} 个词条</p></>}
    </ListPage>
    {edit && <ActionDialog spec={taxonomySpec(kind,edit.row)} onClose={()=>setEdit(undefined)} onSaved={()=>{setEdit(undefined);setNotice('词库已保存。');setRefresh(x=>x+1);}}/>}
  </>;
}
