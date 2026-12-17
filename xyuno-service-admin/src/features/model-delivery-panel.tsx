import { CopyableTextLayout } from '@xinyuzhou/admin-ui';
import { toast } from 'sonner';
import { useEffect, useState } from 'react';
import { useSession } from '@/api/session';
import type { ModelDeliveryResponse, ModelDeliveryStatus, RecordValue } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export function deliveryStatus(item: ModelDeliveryStatus, now: number): { kind: 'confirmed' | 'pending' | 'expired' | 'failed' | 'unknown'; label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' } {
    if (!['failed', 'pending', 'expired', 'confirmed'].includes(item.state)) return { kind: 'unknown', label: '未知状态', tone: 'neutral' };
    if (item.state === 'failed') return { kind: 'failed', label: '异常', tone: 'danger' };
    if (item.state === 'pending' || item.applied_sequence !== item.target_sequence) return { kind: 'pending', label: '等待确认', tone: 'warning' };
    if (item.state === 'expired' || (item.lease_expires_at !== null && Date.parse(item.lease_expires_at) <= now)) return { kind: 'expired', label: '租期已过期', tone: 'danger' };
    if (item.state === 'confirmed' && item.lease_expires_at !== null && Date.parse(item.lease_expires_at) > now) return { kind: 'confirmed', label: '已确认', tone: 'success' };
    return { kind: 'pending', label: '等待确认', tone: 'warning' };
}
export function deliveryLabel(item: ModelDeliveryStatus, now: number) {
    return deliveryStatus(item, now).label;
}
export function deliverySummary({ error, loaded, total, abnormal, unknown, confirmed }: { error: boolean; loaded: boolean; total: number; abnormal: boolean; unknown: boolean; confirmed: number }): { label: string; tone: 'neutral' | 'danger' | 'success' | 'warning' } {
    if (error) return { label: '状态未知', tone: 'neutral' };
    if (!loaded) return { label: '加载中', tone: 'neutral' };
    if (!total) return { label: '暂无节点', tone: 'neutral' };
    if (abnormal) return { label: '异常', tone: 'danger' };
    if (unknown) return { label: '状态未知', tone: 'neutral' };
    if (confirmed === total) return { label: '全部确认', tone: 'success' };
    return { label: confirmed ? '部分确认' : '等待确认', tone: 'warning' };
}
function DeliveryVersion({ value, label }: { value: string; label: string }) {
    return <CopyableTextLayout value={value} label={label}
        renderButton={props => <Button {...props} type="button" variant="ghost" size="sm">复制</Button>}
        onCopied={() => toast.success(`${label}已复制`)} onCopyError={() => toast.error('复制失败，请手动复制')} />;
}

export function DeliveryPanel({ client, refresh, model, focus = 0 }: { client: NonNullable<ReturnType<typeof useSession>['platform']>; refresh: number; focus?: number; model?: { id: string; version: string; scopes: RecordValue[] } }) {
    const [allNodes, setAllNodes] = useState(false);
    const showNodes = (all: boolean) => { setAllNodes(all); setOnlyAbnormal(false); setPage(0); };
    useEffect(() => { showNodes(false); }, [model?.id, model?.version, focus]);
    const [data, setData] = useState<ModelDeliveryResponse | null>(null);
    const [error, setError] = useState('');
    const [now, setNow] = useState(Date.now());
    const [retry, setRetry] = useState(0);
    const [page, setPage] = useState(0);
    const [onlyAbnormal, setOnlyAbnormal] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const read = async () => {
            try {
                const result = await client.request<ModelDeliveryResponse>('/model-catalog/delivery/status', undefined, controller.signal);
                if (!controller.signal.aborted) { setData(result); setError(''); setNow(Date.now()); }
            } catch (e) { if (!controller.signal.aborted) setError((e as Error).message); }
            finally { if (!controller.signal.aborted) timer = setTimeout(() => void read(), 10000); }
        };
        void read();
        const clock = setInterval(() => setNow(Date.now()), 1000);
        return () => { controller.abort(); clearTimeout(timer); clearInterval(clock); };
    }, [client, refresh, retry]);
    const targetKey = (tenant: string, node: string) => JSON.stringify([tenant, node]);
    const targets = new Map<string, { tenant: string; node: string }>();
    if (model && !allNodes) for (const scope of model.scopes) {
        const tenant = String(scope.tenant_id);
        for (const node of scope.node_ids as string[]) targets.set(targetKey(tenant, node), { tenant, node });
    }
    const scopedItems = (data?.items ?? []).filter(item => !model || allNodes || targets.has(targetKey(item.tenant_id, item.node_id)));
    const received = new Set(scopedItems.map(item => targetKey(item.tenant_id, item.node_id)));
    const missing = !data ? [] : [...targets].filter(([key]) => !received.has(key)).map(([, target]) => target);
    const evaluatedItems = scopedItems.map(item => ({ item, status: deliveryStatus(item, now) }));
    const confirmed = evaluatedItems.filter(({ status }) => status.kind === 'confirmed').length;
    const abnormalItems = evaluatedItems.filter(({ item, status }) => status.kind === 'failed' || status.kind === 'expired' || (item.lease_expires_at !== null && Date.parse(item.lease_expires_at) <= now));
    const abnormal = abnormalItems.length > 0;
    const unknown = evaluatedItems.some(({ status }) => status.kind === 'unknown');
    const filteredItems = onlyAbnormal ? abnormalItems : evaluatedItems;
    const summary = deliverySummary({ error: !!error, loaded: !!data, total: scopedItems.length + missing.length, abnormal, unknown, confirmed });
    const date = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
    const safePage = Math.min(page, Math.max(0, Math.ceil(filteredItems.length / 4) - 1));
    const visibleRows = filteredItems.slice(safePage * 4, (safePage + 1) * 4);
    const failure = (item: ModelDeliveryStatus) => item.failure_code ? ({ digest_conflict: '摘要冲突', invalid_snapshot: '快照无效', apply_failed: '应用失败' } as Record<string, string>)[item.failure_code] ?? item.failure_code : '—';
    const status = (item: ModelDeliveryStatus, { kind, label, tone }: ReturnType<typeof deliveryStatus>) => {
        return <div className="flex flex-wrap gap-1"><Badge tone={error ? 'neutral' : tone}>{error ? '状态未知（历史记录）' : label}</Badge>{!error && kind !== 'unknown' && item.emergency && <Badge variant="destructive">紧急下架</Badge>}{!error && item.state === 'pending' && item.lease_expires_at && Date.parse(item.lease_expires_at) <= now && <Badge variant="outline" className="text-destructive">上次授权租期已过期</Badge>}</div>;
    };
    return <section className="grid min-w-0 gap-3 rounded-lg border p-4" id="model-delivery" aria-label="节点分发状态">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold">目录快照节点确认 <Badge tone={summary.tone}>{summary.label}</Badge></h2>
            <div className="ml-auto flex flex-wrap justify-end gap-2">
            {model && <Button variant="outline" size="sm" onClick={() => showNodes(!allNodes)}>{allNodes ? "查看所选模型节点" : "查看全目录节点"}</Button>}
            <Button variant="outline" size="sm" onClick={() => setRetry(v => v + 1)}>刷新节点状态</Button>
            </div>
        </div>
        <div className="flex gap-2">
            <Button variant={onlyAbnormal ? 'outline' : 'secondary'} size="sm" aria-pressed={!onlyAbnormal} onClick={() => { setOnlyAbnormal(false); setPage(0); }}>全部节点</Button>
            <Button variant={onlyAbnormal ? 'secondary' : 'outline'} size="sm" aria-pressed={onlyAbnormal} disabled={!!error || !data} onClick={() => { setOnlyAbnormal(true); setPage(0); }}>仅看异常{error || !data ? '' : `（${abnormalItems.length}）`}</Button>
        </div>
        {onlyAbnormal && !error && data && !abnormal && <p className="text-sm text-muted-foreground">暂无异常节点</p>}
        <p className="break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{model && !allNodes ? `模型 ${model.id} · 发布版本 ${model.version} 的快照节点` : '全目录'}</p>
        {missing.length > 0 && <div role="status" className="text-sm break-words [overflow-wrap:anywhere]">{missing.map(target => <p key={JSON.stringify(target)}>未读到节点状态：租户 {target.tenant} · 节点 {target.node}</p>)}</div>}
        {model && <p className="text-xs text-muted-foreground">节点快照与模型发布版本分别计数；确认不表示推理开通。</p>}
        {error && <p role="alert" className="text-sm text-destructive">节点状态读取失败：{error}。{data ? '历史记录仅供参考，当前状态未知；' : '当前没有可用状态；'}将自动重试。</p>}
        {data && <p className="text-sm">{error ? '上次读取时（已过时）：—' : `最近读取结果：${confirmed}`} / {scopedItems.length + missing.length} 个节点确认 · 授权租期 {data.lease_seconds} 秒</p>}
        <table className="hidden w-full table-fixed text-left text-xs lg:table">
            <thead className="border-b text-muted-foreground"><tr>{['租户 / 节点', '状态', '目标 / 已确认版本', '该确认版本首次回执', '租期到期时间', '失败原因'].map(label => <th key={label} className="p-2 font-medium">{label}</th>)}</tr></thead>
            <tbody>{visibleRows.map(({ item, status: itemStatus }) => <tr key={JSON.stringify([item.tenant_id, item.node_id])} className="border-b align-top last:border-0">
                <td className="break-words p-2 [overflow-wrap:anywhere]">{item.tenant_id}<br/>{item.node_id}</td><td className="p-2">{status(item, itemStatus)}</td>
                <td className="p-2"><div className="grid min-w-0 gap-2"><div>目标 <DeliveryVersion value={item.target_sequence} label="目标版本" /></div><div>{item.applied_sequence === null ? '尚未确认' : <>{item.applied_sequence !== item.target_sequence ? '旧版回执 ' : '当前目标回执 '}<DeliveryVersion value={item.applied_sequence} label="已确认版本" /></>}</div></div></td>
                <td className="p-2">{date(item.acknowledged_at)}</td><td className="p-2">{date(item.lease_expires_at)}</td><td className="break-words p-2 text-destructive">{failure(item)}</td>
            </tr>)}</tbody>
        </table>
        <div className="grid gap-2 lg:hidden">{visibleRows.map(({ item, status: itemStatus }) => <article key={JSON.stringify([item.tenant_id, item.node_id])} className="min-w-0 rounded-md border p-3 text-sm break-words [overflow-wrap:anywhere]">
            <h3 className="mb-2 font-medium">租户 {item.tenant_id} · 节点 {item.node_id}</h3>{status(item, itemStatus)}
            <dl className="mt-2 grid min-w-0 gap-2 [&>div]:min-w-0 [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere]">
                <div><dt>目标版本：</dt><dd><DeliveryVersion value={item.target_sequence} label="目标版本" /></dd></div>
                <div><dt>最近确认版本：</dt><dd>{item.applied_sequence === null ? '尚未确认' : <DeliveryVersion value={item.applied_sequence} label="已确认版本" />}</dd></div>
                <div><dt>该确认版本首次回执：</dt><dd>{date(item.acknowledged_at)}</dd></div>
                <div><dt>租期到期时间：</dt><dd>{date(item.lease_expires_at)}</dd></div>
            </dl>
            {item.failure_code && <p className="mt-2 text-destructive">失败：{failure(item)}</p>}
        </article>)}</div>
        {data && filteredItems.length > 4 && <nav aria-label="节点分页" className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="outline" size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>上一组节点</Button>
            <span>第 {safePage + 1} / {Math.ceil(filteredItems.length / 4)} 组 · 共 {filteredItems.length} 个节点</span>
            <Button variant="outline" size="sm" disabled={safePage >= Math.ceil(filteredItems.length / 4) - 1} onClick={() => setPage(safePage + 1)}>下一组节点</Button>
        </nav>}
    </section>;
}
