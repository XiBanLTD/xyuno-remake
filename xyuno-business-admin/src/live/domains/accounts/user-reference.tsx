import { useBackSearch } from '../../shared/back-link';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { EntityLink } from '../../shared/entity-link';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Button } from '@/components/ui/button';
import { useAdmin } from '../../auth/session';
import { adminRequest, str, type Row } from '../../infra/api';
import { getActiveTarget } from '../../infra/target';
import { display } from '../../shared/display';

const statusNames: Record<string, string> = { active: '正常', suspended: '已停用', deactivated: '已注销' };
const sourceNames: Record<string, string> = { xiaohongshu: '小红书', invitation: '邀请码', admin: '后台创建' };
// One read per account and target within the page; failures are not cached so the reader can retry.
const previews = new Map<string, Promise<Row>>();
// The server scopes the read to the operator's tenant; the page's tenant hint is not sent.
function readPreview(token: string, id: string) {
  const key = JSON.stringify([getActiveTarget().id, token, id]);
  let pending = previews.get(key);
  if (!pending) {
    pending = adminRequest(token, 'product/accounts/' + encodeURIComponent(id) + '/summary');
    previews.set(key, pending);
    pending.catch(() => previews.delete(key));
  }
  return pending;
}

function AccountPreview({ id }: { id: string }) {
  const { token } = useAdmin();
  const [state, setState] = useState<{ row?: Row; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState({});
    readPreview(token, id).then(row => { if (current) setState({ row }); }, () => { if (current) setState({ error: '暂时无法读取账号摘要' }); });
    return () => { current = false; };
  }, [token, id, attempt]);
  if (state.error) return <div role="alert" className="flex items-center justify-between gap-2"><span>{state.error}</span><Button type="button" size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}>重试</Button></div>;
  if (!state.row) return <p role="status" className="text-muted-foreground">正在读取账号摘要…</p>;
  const row = state.row;
  return <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-muted-foreground">
    <dt>名称</dt><dd>{str(row.name) || '未设置'}</dd>
    <dt>状态</dt><dd>{statusNames[str(row.product_status)] || '状态未确认'}{row.is_beta === true && ' · 内测'}</dd>
    <dt>租户</dt><dd>{str(row.tenant_id) || '—'}</dd>
    <dt>来源</dt><dd>{sourceNames[str(row.registration_source)] || '未记录'}</dd>
    <dt>注册</dt><dd>{display(row.created_at, 'created_at')}</dd>
    <dt>最近活跃</dt><dd>{row.last_active_at ? display(row.last_active_at, 'last_active_at') : '暂无记录'}</dd>
  </dl>;
}

export function UserReference({ id, tenantId, canOpen, empty = '无关联用户', backLabel, text }: { id: string; tenantId?: string; canOpen: boolean; empty?: string; backLabel?: string; text?: string }) {
  const back = useBackSearch(backLabel ?? '');
  const link = <EntityLink value={id ? (text || id) : id} empty={empty} link={canOpen ? <Link to="/$module" params={{ module: 'accounts' }} search={{ record: id, ...(tenantId ? { tenant_id: tenantId } : {}), ...(backLabel ? back : {}) }} /> : undefined} />;
  // The preview only accompanies a link the reader may already open; it never replaces navigation.
  if (!canOpen || !id || getActiveTarget().version !== 'v1') return link;
  return <HoverCard>
    <HoverCardTrigger asChild><span className="inline">{link}</span></HoverCardTrigger>
    <HoverCardContent aria-label="账号摘要"><AccountPreview id={id} /></HoverCardContent>
  </HoverCard>;
}
