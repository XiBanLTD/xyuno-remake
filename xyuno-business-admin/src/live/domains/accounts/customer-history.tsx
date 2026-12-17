import { conclusionNames } from "../workflows/labels";
import { useAdmin } from "../../auth/session";
import { accountReturnFilters } from "./account-return";
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { DeferredLoading } from '@xinyuzhou/admin-ui';
import { rows, str, type Row } from '../../infra/api';
import { useResourceRead } from '../../infra/resource';
import { useQuery } from '../../infra/query';
import { display } from '../../shared/display';

const names: Record<string,string> = {publication:'作品',review:'审核',report:'举报'};
export function CustomerHistory({account}: {account: Row}) {
  return <CustomerHistoryPage key={JSON.stringify([account.tenant_id,account.id])} account={account} />;
}
function CustomerHistoryPage({account}: {account: Row}) {
  const [query] = useQuery();
  const {profile} = useAdmin();
  const [cursor,setCursor] = useState('');
  const {data,loading,error,refresh} = useResourceRead('product/accounts/' + encodeURIComponent(str(account.id)) + '/history?' + new URLSearchParams({limit:'20',...(cursor ? {cursor} : {})}), true);
  return <section aria-label="作品与审核举报历史" className="grid min-w-0 gap-3">
    <h3 className="text-sm font-semibold">作品与审核举报历史</h3>
    {loading && !data && <DeferredLoading><p role="status">正在读取历史…</p></DeferredLoading>}
    {error && <div role="alert"><p>{error}</p><Button variant="outline" onClick={refresh}>重试</Button></div>}
    {data && <>
      {!rows(data.items).length && <p className="text-sm text-muted-foreground">暂无关联记录。</p>}
      <ul className="divide-y rounded-lg border px-3">{rows(data.items).map(item => <li key={str(item.kind)+':'+str(item.id)} className="grid min-w-0 gap-2 py-3 text-sm [overflow-wrap:anywhere]">
        <p className="font-medium">{names[str(item.kind)] || str(item.kind)} · {str(item.title) || (item.publication_id ? '作品 '+str(item.publication_id) : '案卷 '+str(item.work_order_id))}</p>
        <p className="min-w-0 text-xs text-muted-foreground whitespace-normal">{display(item.status)} · {display(item.created_at,'created_at')}{typeof item.round === 'number' && Number.isInteger(item.round) && item.round > 0 ? ` · 第 ${item.round} 轮` : item.review_id ? ` · 审核编号 ${str(item.review_id)}` : ''}</p>
        {profile.role === "superadmin" && item.tenant_id && item.tenant_id !== account.tenant_id && <p className="text-xs text-muted-foreground">案件租户：{str(item.tenant_id)}</p>}
        {item.conclusion && item.conclusion !== item.status && <p>结论：{conclusionNames[str(item.conclusion)] || (item.conclusion === "undecided" ? "未决定" : "未知结论")}</p>}
        {item.reporter_id && <p className="text-xs text-muted-foreground">举报人：{str(item.reporter_id)}</p>}
        {item.target_account_id && <p className="text-xs text-muted-foreground">被举报账号：{str(item.target_account_id)}</p>}
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">{item.publication_id && <Link className="text-primary underline" to="/$module" params={{module:'publications'}} search={{record:str(item.publication_id),tenant_id:str(item.tenant_id),statuses:'published,withdrawn',return_account_id:str(account.id),return_account_tenant:str(account.tenant_id),return_account_query:JSON.stringify(accountReturnFilters(query))}}>查看关联作品</Link>}
        {item.work_order_id && <Link className="text-primary underline" to="/$module" params={{module:'work-orders'}} search={{record:str(item.work_order_id),tenant_id:str(item.tenant_id),return_account_id:str(account.id),return_account_tenant:str(account.tenant_id),return_account_query:JSON.stringify(accountReturnFilters(query))}}>查看原工单</Link>}</div>
      </li>)}</ul>
      <div className="flex gap-2"><Button variant="outline" disabled={!cursor || loading} onClick={()=>setCursor('')}>首页</Button><Button variant="outline" disabled={!data.next_cursor || loading} onClick={()=>setCursor(str(data.next_cursor))}>下一页</Button></div>
    </>}
  </section>;
}
