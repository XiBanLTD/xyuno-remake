import { useEffect, useState } from 'react';
import { useSession } from '@/api/session';
import type { ModelDeliveryResponse, ModelDeliveryStatus } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export function deliveryLabel(item: ModelDeliveryStatus, now: number) {
    if (item.state === 'failed') return '异常';
    if (item.state === 'pending' || item.applied_sequence !== item.target_sequence) return '等待确认';
    if (item.state === 'expired' || (item.lease_expires_at !== null && Date.parse(item.lease_expires_at) <= now)) return '租期已过期';
    if (item.state === 'confirmed' && item.applied_sequence === item.target_sequence && item.lease_expires_at !== null && Date.parse(item.lease_expires_at) > now) return '已确认';
    return '等待确认';
}
export function DeliveryPanel({ client, refresh }: { client: NonNullable<ReturnType<typeof useSession>['platform']>; refresh: number }) {
    const [data, setData] = useState<ModelDeliveryResponse | null>(null);
    const [error, setError] = useState('');
    const [now, setNow] = useState(Date.now());
    const [retry, setRetry] = useState(0);
    const [page, setPage] = useState(0);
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
    const confirmed = data?.items.filter(i => deliveryLabel(i, now) === '已确认').length ?? 0;
    const abnormal = data?.items.some(i => ['异常', '租期已过期'].includes(deliveryLabel(i, now)));
    const summary = error ? '状态未知' : !data ? '加载中' : !data.items.length ? '暂无节点' : abnormal ? '异常' : confirmed === data.items.length ? '全部确认' : confirmed ? '部分确认' : '等待确认';
    const date = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
    const safePage = Math.min(page, Math.max(0, Math.ceil((data?.items.length ?? 0) / 4) - 1));
    const visibleRows = data?.items.slice(safePage * 4, (safePage + 1) * 4) ?? [];
    const failure = (item: ModelDeliveryStatus) => item.failure_code ? ({ digest_conflict: '摘要冲突', invalid_snapshot: '快照无效', apply_failed: '应用失败' } as Record<string, string>)[item.failure_code] ?? item.failure_code : '—';
    const status = (item: ModelDeliveryStatus) => {
        const label = deliveryLabel(item, now);
        const tone = label === '已确认' ? 'success' : label === '等待确认' ? 'warning' : 'danger';
        return <div className="flex flex-wrap gap-1"><Badge tone={error ? 'neutral' : tone}>{error ? '状态未知（历史记录）' : label}</Badge>{item.emergency && <Badge variant="destructive">紧急下架</Badge>}{item.state === 'pending' && item.lease_expires_at && Date.parse(item.lease_expires_at) <= now && <Badge variant="outline" className="text-destructive">上次授权租期已过期</Badge>}</div>;
    };
    return <section className="grid gap-3 rounded-lg border p-4" aria-label="节点分发状态">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold">节点分发状态 <Badge variant={abnormal || error ? 'destructive' : 'secondary'}>{summary}</Badge></h2>
            <Button variant="outline" size="sm" onClick={() => setRetry(v => v + 1)}>刷新节点状态</Button>
        </div>
        <p className="text-xs text-muted-foreground">全目录 · 每 10 秒刷新 · 确认表示快照已应用，不代表推理已开通；租期过期不等同失联。</p>
        {error && <p role="alert" className="text-sm text-destructive">节点状态读取失败：{error}。{data ? '历史记录仅供参考，当前状态未知；' : '当前没有可用状态；'}将自动重试。</p>}
        {data && <p className="text-sm">{error ? '上次读取时（已过时）：—' : `最近读取结果：${confirmed}`} / {data.items.length} 个节点确认 · 授权租期 {data.lease_seconds} 秒</p>}
        <table className="hidden w-full table-fixed text-left text-xs lg:table">
            <thead className="border-b text-muted-foreground"><tr>{['租户 / 节点', '状态', '目标 / 已确认版本', '该确认版本首次回执', '租期到期时间', '失败原因'].map(label => <th key={label} className="p-2 font-medium">{label}</th>)}</tr></thead>
            <tbody>{visibleRows.map(item => <tr key={JSON.stringify([item.tenant_id, item.node_id])} className="border-b align-top last:border-0">
                <td className="break-words p-2">{item.tenant_id}<br/>{item.node_id}</td><td className="p-2">{status(item)}</td>
                <td className="break-all p-2">目标 {item.target_sequence}<br/>已确认 {item.applied_sequence ?? '尚未确认'}</td>
                <td className="p-2">{date(item.acknowledged_at)}</td><td className="p-2">{date(item.lease_expires_at)}</td><td className="break-words p-2 text-destructive">{failure(item)}</td>
            </tr>)}</tbody>
        </table>
        <div className="grid gap-2 lg:hidden">{visibleRows.map(item => <article key={JSON.stringify([item.tenant_id, item.node_id])} className="min-w-0 rounded-md border p-3 text-sm break-words">
            <h3 className="mb-2 font-medium">租户 {item.tenant_id} · 节点 {item.node_id}</h3>{status(item)}
            <dl className="mt-2 grid gap-1"><div>目标版本：{item.target_sequence} · 最近确认版本：{item.applied_sequence ?? '尚未确认'}</div><div>该确认版本首次回执：{date(item.acknowledged_at)}</div><div>租期到期时间：{date(item.lease_expires_at)}</div></dl>
            {item.failure_code && <p className="mt-2 text-destructive">失败：{failure(item)}</p>}
        </article>)}</div>
        {data && data.items.length > 4 && <nav aria-label="节点分页" className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="outline" size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>上一组节点</Button>
            <span>第 {safePage + 1} / {Math.ceil(data.items.length / 4)} 组 · 共 {data.items.length} 个节点</span>
            <Button variant="outline" size="sm" disabled={safePage >= Math.ceil(data.items.length / 4) - 1} onClick={() => setPage(safePage + 1)}>下一组节点</Button>
        </nav>}
    </section>;
}
