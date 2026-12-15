import { RightDrawer } from "@/components/shared/right-drawer";
import { Link } from "@tanstack/react-router";
import { percent } from "../analytics/statistics-summary";
import { Facts } from "./billing-display";
import { RequestNotification } from "../../shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { ListPagination } from "../../shared/lists/list-pagination";
import { useLocalListPaging } from "../../shared/lists/local-list-paging";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProviderIcon, DataTable, ListPage, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { object, rows, str, type Row } from "../../infra/api";
import { ModelAccessLink } from "./model-access-link";
import { ActionDialog } from "../../shared/action-dialog";
import { priceForm, type FormSpec } from "../../shared/operations/forms";
import { ListEmpty } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { channels, channelName, credits, modes, priceText } from "./billing-display";
import { useResourceRead } from "../../infra/resource";

const modelOrder = new Intl.Collator("zh-CN", { numeric: true });

export function managedPriceState(price: Row | undefined, model: Row | undefined) {
  if (!model || !str(model.pricing_ref).startsWith('price:')) return undefined;
  if (!price) return '受管售价缺失，调用将被拒绝';
  if (price.enabled !== true) return '受管售价已停用，调用将被拒绝';
  if (str(model.pricing_ref) !== `price:${str(price.model)}:${str(price.revision)}`) return '受管售价版本不匹配，调用将被拒绝';
  return undefined;
}

export function accessChecks(route: Row | undefined, price: Row | undefined, distribution: Row | undefined, distributed: boolean, pending: boolean) {
  if (pending) return [{ text: "模型信息尚未确认，请刷新后核对。", price: false }];
  const checks: { text: string; price: boolean }[] = [];
  if (distribution?.state === "unavailable" && (route || price || distributed)) checks.push({ text: "分发状态不可用，暂无法核对，请刷新后检查节点分发。", price: false });
  else if (distribution && distribution.state !== "disabled") {
    if (distributed && (!route || route.enabled === false)) checks.push({ text: "已分发但本地路由缺失或停用，请在模型接入配置中核对路由。", price: false });
    const managed = rows(distribution?.models).find(model => str(model.id) === str(route?.model ?? price?.model));
  const managedFailure = managedPriceState(price, managed);
  if (managedFailure) checks.push({ text: managedFailure, price: true });
  if (!str(managed?.pricing_ref).startsWith("price:") && route && route.enabled !== false && !distributed) checks.push({ text: "路由已启用，但当前分发快照未收录，请核对节点分发配置并刷新。", price: false });
  }
  if (route && route.enabled !== false && (!price || price.enabled === false) && price?.mode !== "free") checks.push({ text: `${price ? "售价已停用" : "未配置售价"}，当前免费。如需收费，请设置售价。`, price: true });
  return checks;
}

interface ModelPricesProps {
  embedded?: boolean;
  refreshVersion?: number;
  summary?: Row;
  summaryPending?: boolean;
  channel?: string;
  model?: string;
  detailQuery?: Record<string, string>;
}

export function ModelPricesPage({ embedded, summary, summaryPending = false, channel, model: scopeModel, refreshVersion, detailQuery = {} }: ModelPricesProps = {}) {
  const { data, loading, error, refresh } = useResourceRead("product/prices", true);
  useEffect(() => { if (refreshVersion) refresh(); }, [refreshVersion]);
  const [historyOnly, setHistoryOnly] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [routeState, setRouteState] = useState("");
  const [search, setSearch] = useState("");
  const [selectedChannels, setChannels] = useState<string[]>([]);
  const [selectedModes, setModes] = useState<string[]>([]);
  const [selectedStates, setStates] = useState<string[]>([]);
  const [sort, setSort] = useState<TableSort>(null);
  const [detailModel, setDetailModel] = useState<string>();
  useEffect(() => { if (!data) setDetailModel(undefined); }, [data]);
  const [editor, setEditor] = useState<FormSpec>();
  const prices = new Map(rows(data?.items ?? data?.prices).map((p) => [str(p.model), p]));
  const routes = new Map(rows(data?.routes).map((r) => [str(r.model), r]));
  const distribution = data?.distribution ? object(data.distribution) : undefined;
  const distributed = new Map(rows(distribution?.models).map(item => [str(item.id), item]));
  const usage = new Map(rows(summary?.by_model).map(group => [str(group.key), group]));
  const hasUsage = Array.isArray(summary?.by_model);
  const scopeChannels = channel?.split(",").filter(Boolean) ?? [];
  const matchesScope = (id: string) => (!scopeModel || id === scopeModel) &&
    (!scopeChannels.length || scopeChannels.includes(str(routes.get(id)?.channel) || "unknown") || usage.has(id));
  const models = [...new Set([...routes.keys(), ...prices.keys(), ...usage.keys(), ...distributed.keys()])].filter(matchesScope).sort();
  const requests = (id: string) => summaryPending ? null : usage.get(id)?.request_count ?? (hasUsage ? 0 : null);
  const formatCount = (value: unknown) => value == null ? "—" : BigInt(String(value)).toLocaleString("zh-CN");
  const availability = (price: Row | undefined) => !price ? "missing" : price.enabled ? "enabled" : "disabled";
  const routeStatus = (id: string) => !routes.has(id) ? "missing" : routes.get(id)?.enabled === false ? "disabled" : "enabled";
  const checksByModel = new Map(models.map(id => [id,
    accessChecks(routes.get(id), prices.get(id), distribution, distributed.has(id), !data),
  ]));
  const checksFor = (id: string) => checksByModel.get(id) ?? [];
  const checksPending = !data || loading || !!error;
  const historyPending = checksPending || summaryPending || !hasUsage || (!!distribution && (distribution.state !== "active" || !Array.isArray(distribution.models)));
  const isHistoryOnly = (id: string) => !historyPending && BigInt(String(usage.get(id)?.request_count ?? 0)) > 0 && !routes.has(id) && !prices.has(id) && !distributed.has(id);
  const visible = models.filter(
    (model) =>
      (!historyOnly || isHistoryOnly(model)) &&
      (!needsCheck || checksFor(model).length > 0) &&
      (!routeState || routeStatus(model) === routeState) &&
      model.toLowerCase().includes(search.trim().toLowerCase()) &&
      (!selectedChannels.length || selectedChannels.includes(str(routes.get(model)?.channel) || "unknown")) &&
      (!selectedStates.length || selectedStates.includes(availability(prices.get(model)))) &&
      (!selectedModes.length || selectedModes.includes(str(prices.get(model)?.mode) || "missing")),
  );
  if (sort) {
    const direction = sort.direction === "asc" ? 1 : -1;
    const cap = (model: string) => {
      const price = prices.get(model);
      return !price || price.mode === "free" || price.max_charge == null ? null : BigInt(str(price.max_charge));
    };
    visible.sort((a, b) => {
      if (["max", "request_count", "total_tokens"].includes(sort.columnId)) {
        const numeric = (id: string) => {
          if (sort.columnId === "max") return cap(id);
          const value = sort.columnId === "request_count" ? requests(id) : usage.get(id)?.total_tokens;
          return value == null ? null : BigInt(str(value));
        };
        const left = numeric(a), right = numeric(b);
        return left === null || right === null ? Number(left === null) - Number(right === null) : (left < right ? -1 : left > right ? 1 : 0) * direction;
      }
      return modelOrder.compare(a, b) * direction;
    });
  }
  const paging = useLocalListPaging(visible, JSON.stringify([historyOnly, needsCheck, routeState, search, selectedChannels, selectedStates, selectedModes, sort, channel, scopeModel]));
  const modelOption = (model: string) => {
    const route = routes.get(model);
    const channel = str(route?.channel) || "unknown";
    return { model, channel, channelLabel: channelName(channel), label: model + (route?.enabled === false ? "（路由已停用）" : "") };
  };
  const unpriced = [...routes.keys()].filter(model => !prices.has(model)).map(modelOption);
  const records = paging.items.map(model => ({ model, price: prices.get(model), route: routes.get(model) }));
  const columns: DataColumn<(typeof records)[number]>[] = [
    { id: "model", sortable: true, header: "公开模型", cellClassName: "font-medium", cell: ({model, route}) => <TableText>
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <button type="button" className="text-primary hover:underline focus-visible:outline focus-visible:outline-2" onClick={() => setDetailModel(model)}>{model}</button>
        {distributed.get(model)?.display_name && <small className="text-muted-foreground"> · {str(distributed.get(model)?.display_name)}</small>}
        {route && route.enabled !== false && <StatusBadge tone="success">路由启用</StatusBadge>}
        {!route && data && <small className="text-muted-foreground"> · 暂无路由</small>}
        {route?.enabled === false && <small className="text-muted-foreground"> · 路由已停用</small>}
      </span>
    </TableText> },
    { id: "channel", filter: {options: Object.entries(channels), values: selectedChannels, onChange: setChannels}, header: "接入渠道", cell: ({route}) => <span className="inline-flex items-center gap-2"><ProviderIcon vendor={str(route?.channel)} size={16} />{channelName(route?.channel)}</span> },
    ...(embedded ? [
      { id: "request_count", sortable: true, header: "期间请求数", align: "end" as const, cell: ({model}: {model:string}) => formatCount(requests(model)) },
      { id: "total_tokens", sortable: true, header: "已知 Token", align: "end" as const, cell: ({model}: {model:string}) => formatCount(usage.get(model)?.total_tokens) },
    ] : []),
    { id: "price", filter: {options: [...Object.entries(modes),["missing","未配置"]], values: selectedModes, onChange: setModes}, align: "end", header: "客户售价", cell: ({price,route,model}) => managedPriceState(price, distributed.get(model)) || (price?.mode === "free" ? "免费" : price ? <TableText>
      {priceText(price)} ·
      <small className="text-muted-foreground">{modes[str(price.mode)]}{price.enabled === false && " · 当前免费"}</small>
    </TableText> : route ? "默认免费" : "—") },
    { id: "pricing_ref", header: "发布价格引用", cell: ({price,model}) => price?.enabled === true && price.revision != null ? <TableText><code>{`price:${model}:${str(price.revision)}`}</code>{str(distributed.get(model)?.pricing_ref) && <small className="block text-muted-foreground">已分发：{str(distributed.get(model)?.pricing_ref)}</small>}</TableText> : "售价未启用" },
    { id: "max", sortable: true, align: "end", header: "单次上限", cell: ({price}) =>
      price && price.mode !== "free" ? credits(price.max_charge) + " 积分" : "—" },
    { id: "enabled", filter: {options: [["enabled","已启用"],["disabled","已停用"],["missing","未配置"]], values: selectedStates, onChange: setStates}, header: "售价状态", cell: ({price}) => <StatusBadge tone={!data ? "neutral" : !price ? "warning" : price.enabled ? "success" : "neutral"}>{!data ? "未读取" : !price ? "未配置" : price.enabled ? "已启用" : "已停用"}</StatusBadge> },
    ...(distribution ? [{ id: "distribution", header: "节点分发", cell: ({model}: {model: string}) => distribution.state === "unavailable" ? "状态不可用" : distributed.has(model) ? `已分发 · v${str(distributed.get(model)?.version)} · 序列 ${str(distribution.sequence)}` : "未分发" }] : []),
    { id: "actions", fixed: true, header: "操作", cell: ({price, route, model}) => !price && !route ? <span className="text-muted-foreground">{data ? distributed.has(model) ? "待配置路由" : isHistoryOnly(model) ? "仅历史用量" : "状态待确认" : "售价不可用"}</span> :
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditor(priceForm(price ?? { model }, [modelOption(model)]))}>{price ? "编辑售价" : "设置售价"}</Button>
        {route && (model === "qwen3.7-plus" ? <span className="text-muted-foreground">内置接入</span> : <ModelAccessLink model={model} />)}
      </div> },
  ];
  const detailChecks = detailModel ? accessChecks(routes.get(detailModel), prices.get(detailModel), distribution, distributed.has(detailModel), checksPending) : [];
  const detailPrice = detailModel ? prices.get(detailModel) : undefined;
  const detailRoute = detailModel ? routes.get(detailModel) : undefined;
  const detailUsage = detailModel ? usage.get(detailModel) : undefined;
  const currentBilling = managedPriceState(detailPrice, detailModel ? distributed.get(detailModel) : undefined) || (!data || error || !detailRoute ? "无法确定" :
    !detailPrice ? "免费（未配置售价）" :
    detailPrice.enabled === false ? "免费（配置售价已停用）" :
    modes[str(detailPrice.mode)] || "未知");
  const prefs = useTableColumns("business", embedded ? "system-models" : "model-prices", columns);
  return (
    <section className="grid min-w-0 gap-5">
      <ListPage
        pagination={(data || hasUsage) && <ListPagination {...paging.pagination} count={paging.items.length} />}
        filters={<ListToolbar actions={<div className="flex flex-wrap items-center gap-2">
          {data && !unpriced.length && <span className="text-sm text-muted-foreground">暂无待定价模型</span>}
          <Button disabled={!unpriced.length} onClick={() => setEditor(priceForm({}, unpriced))}>新建售价</Button>
        </div>} embedded refresh={refresh} loading={loading}>
          <div className="flex flex-wrap items-center gap-3">
            <Input
              aria-label="搜索模型"
              placeholder="搜索公开模型 ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-52 min-w-0 max-w-full"
            />

          </div>
        </ListToolbar>}>
        {embedded && data && <div className="flex flex-wrap gap-2" role="group" aria-label="模型状态快捷筛选">
          <Button size="sm" variant="outline" aria-pressed={!historyOnly && !needsCheck && !routeState && !selectedStates.length} className={!historyOnly && !needsCheck && !routeState && !selectedStates.length ? "border-primary/35 bg-primary/10 text-primary" : undefined} onClick={() => { setRouteState(""); setStates([]); setNeedsCheck(false); setHistoryOnly(false); }}>全部模型 {models.length}</Button>
          <Button size="sm" variant="outline" aria-pressed={needsCheck} disabled={checksPending}
            className={needsCheck ? "border-primary/35 bg-primary/10 text-primary" : undefined}
            onClick={() => { setNeedsCheck(!needsCheck); setHistoryOnly(false); }}>
            待核对 {checksPending ? "—" : models.filter(id => checksFor(id).length > 0).length}
          </Button>
          <Button size="sm" variant="outline" aria-pressed={historyOnly} disabled={historyPending} className={historyOnly ? "border-primary/35 bg-primary/10 text-primary" : undefined} onClick={() => { setHistoryOnly(!historyOnly); setNeedsCheck(false); }}>仅历史用量 {historyPending ? "—" : models.filter(isHistoryOnly).length}</Button>
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-muted/40 p-1">
            <span className="px-2 text-xs text-muted-foreground">路由</span>
            {[["enabled", "路由启用"], ["disabled", "路由已停用"], ["missing", "暂无路由"]].map(([value, label]) =>
              <Button key={value} size="sm" variant="outline" className={routeState === value ? "border-primary/35 bg-primary/10 text-primary" : undefined} aria-pressed={routeState === value} onClick={() => setRouteState(routeState === value ? "" : value)}>{label} <span className="text-xs tabular-nums opacity-70">{models.filter(id => routeStatus(id) === value).length}</span></Button>)}
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-muted/40 p-1">
            <span className="px-2 text-xs text-muted-foreground">售价</span>
            {[["missing", "售价缺失"], ["disabled", "售价停用"]].map(([value, label]) =>
              <Button key={value} size="sm" variant="outline" className={selectedStates.includes(value) ? "border-primary/35 bg-primary/10 text-primary" : undefined} aria-pressed={selectedStates.includes(value)} onClick={() => setStates(selectedStates.includes(value) ? [] : [value])}>{label} <span className="text-xs tabular-nums opacity-70">{models.filter(id => availability(prices.get(id)) === value).length}</span></Button>)}
          </div>
          {(historyOnly || needsCheck || routeState || selectedStates.length > 0) && <Button size="sm" variant="ghost" onClick={() => { setRouteState(""); setStates([]); setNeedsCheck(false); setHistoryOnly(false); }}>清除状态筛选</Button>}
        </div>}
        {!(embedded && historyOnly) && <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">受管分发模型要求已启用且版本匹配的售价，否则拒绝调用。未受管模型保持原计费规则。</p>}
        {historyOnly && historyPending && <p role="status" className="text-sm text-muted-foreground">正在等待用量和模型信息确认，暂无法筛选仅历史用量。</p>}
        {loading && !data && <DeferredLoading><p role="status">正在读取售价…</p></DeferredLoading>}
        <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
        {(data || hasUsage) && <DataTable columnEditor={prefs.editor} sorting={{ value: sort, onChange: setSort }} rows={records}
          rowOffset={(paging.pagination.page - 1) * paging.pagination.pageSize}
          columns={prefs.visibleColumns} sizing={prefs.sizing} rowKey={row => row.model}
          empty={!error && !(historyOnly && historyPending) && <ListEmpty title={models.length ? "没有符合条件的模型" : "暂无模型或售价"} />} />}
      </ListPage>
      {detailModel && <RightDrawer title="模型详情" description={detailModel} onClose={() => setDetailModel(undefined)}
        footer={<Button asChild><Link to="/$module" params={{module:"billing"}} search={{
          ...Object.fromEntries(["date_from","date_to","user_id","tenant_id","user_name","channel","request_id","status"].filter(key => detailQuery[key]).map(key => [key, detailQuery[key]])),
          model: detailModel,
        }}>查看调用账单</Link></Button>}>
        <div className="grid gap-5">

          {loading && <p role="status" className="text-sm text-muted-foreground">正在刷新模型信息…</p>}
          {embedded && <section className="grid gap-2 border-b pb-3" aria-label="接入检查">
            <h3 tabIndex={0} className="text-sm font-semibold focus-visible:outline focus-visible:outline-2">接入检查</h3>
            {isHistoryOnly(detailModel) ? <p className="text-sm text-muted-foreground">该模型在所选期间有调用记录，目前没有路由、分发或售价。历史结算以原模型 ID 的调用账单为准。</p> : historyPending && !detailRoute && !detailPrice ? <p className="text-sm text-muted-foreground">模型用量或分发信息尚未确认，请刷新后核对。</p> : detailChecks.length ? detailChecks.map(check => (
              <div key={check.text} className="grid gap-2 text-sm">
                <p>{check.text}</p>
                {check.price && <Button size="sm" variant="outline" className="justify-self-start"
                  disabled={checksPending}
                  onClick={() => {
                    const spec = priceForm(detailPrice ?? { model: detailModel }, [modelOption(detailModel)]);
                    setDetailModel(undefined);
                    setEditor(spec);
                  }}>设置售价</Button>}
              </div>
            )) : <p className="text-sm text-muted-foreground">当前配置未发现待核对项。</p>}
          </section>}
          <h3 tabIndex={0} className="text-sm font-semibold focus-visible:outline focus-visible:outline-2">接入状态</h3><Facts entries={[
            ["公开名称", str(distributed.get(detailModel)?.display_name) || "未记录"],
            ["公开模型 ID", detailModel],
            ["接入渠道", routes.has(detailModel) ? channelName(routes.get(detailModel)?.channel) : "未记录"],
            ["路由", !data ? "未读取" : !routes.has(detailModel) ? "暂无路由（可能仅有历史记录）" : routes.get(detailModel)?.enabled === false ? "已停用" : "已启用"],
            ["节点分发", !data ? "未读取" : !distribution ? "当前未启用节点分发" : distribution.state === "unavailable" ? "状态不可用" : distributed.has(detailModel) ? `已分发 · v${str(distributed.get(detailModel)?.version)} · 序列 ${str(distribution.sequence)}` : "当前快照未分发"],
          ]} /><h3 className="border-t pt-4 text-sm font-semibold">客户售价</h3><Facts entries={[
            ["客户售价状态", !data ? "未读取" : !prices.has(detailModel) ? "未配置" : prices.get(detailModel)?.enabled === false ? "已停用" : "已启用"],
            ["当前计费方式", currentBilling],
            ["当前价格引用", detailPrice?.enabled === true && detailPrice.revision != null ? `price:${detailModel}:${str(detailPrice.revision)}` : "售价未启用，无法用于发布"],
            ["分发价格引用", str(distributed.get(detailModel)?.pricing_ref) || "未受管"],
            ["模型定位", <Link to="/$module" params={{module:"system-models"}} search={{view:"access",model:detailModel}}>查看模型接入</Link>],
            ["配置计费方式", detailPrice ? modes[str(detailPrice.mode)] || "未知" : "未配置"],
            ["配置售价", detailPrice ? priceText(detailPrice) : "未配置"],
            ["单次上限", detailPrice && detailPrice.mode !== "free" && detailPrice.max_charge != null ? credits(detailPrice.max_charge) + " 积分" : "—"],
          ]} /><h3 className="border-t pt-4 text-sm font-semibold">用量</h3><p className="text-xs text-muted-foreground">{detailQuery.date_from || "未指定"} 至 {detailQuery.date_to || "未指定"} · 北京时间</p><Facts entries={[
            ["期间请求数", formatCount(requests(detailModel))],
            ["已知 Token", formatCount(detailUsage?.total_tokens)],
            ["Token 记录覆盖率", detailUsage?.coverage_pct == null ? "未记录" : percent(detailUsage?.coverage_pct)],
          ]} />

        </div>
      </RightDrawer>}
      {editor && (
        <ActionDialog
          spec={editor}
          onClose={() => setEditor(undefined)}
          onSaved={() => {
            setEditor(undefined);
            toast.success("客户售价已保存");
            refresh();
          }}
        />
      )}
    </section>
  );
}
