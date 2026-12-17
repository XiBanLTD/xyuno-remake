import { ModelReference } from "./model-reference";
import { getActiveTarget } from "../../infra/target";
import { RightDrawer } from "@/components/shared/right-drawer";
import { Link } from "@tanstack/react-router";
import { percent } from "../analytics/statistics-summary";
import { Facts } from "./billing-display";
import { RequestNotification } from "../../shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { ListPagination, parseUrlSort, urlSort } from "../../shared/lists/list-pagination";
import { useQuery } from "../../infra/query";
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

export function currentPriceReference(price: Row | undefined, model: string) {
  return price?.enabled === true && Number.isSafeInteger(Number(price.revision)) && Number(price.revision) > 0 ? `price:${model}:${str(price.revision)}` : "售价未启用或版本无效，无法用于发布";
}

export function managedPriceState(price: Row | undefined, model: Row | undefined) {
  if (!model || !Object.prototype.hasOwnProperty.call(model, 'pricing_ref')) return undefined;
  if (!/^price:.+:[1-9]\d*$/.test(str(model.pricing_ref))) return '受管价格引用缺失或无效，调用将被拒绝';
  if (!price) return '受管售价缺失，调用将被拒绝';
  if (price.enabled !== true) return '受管售价已停用，调用将被拒绝';
  if (!Number.isSafeInteger(Number(price.revision)) || Number(price.revision) <= 0) return '受管售价版本无效，调用将被拒绝';
  if (str(model.pricing_ref) !== `price:${str(price.model)}:${str(price.revision)}`) return '受管售价版本不匹配，调用将被拒绝';
  return undefined;
}

export function accessChecks(route: Row | undefined, price: Row | undefined, distribution: Row | undefined, distributed: boolean, pending: boolean, modelId?: string) {
  if (pending) return [{ text: "模型信息尚未确认，请刷新后核对。", price: false }];
  const checks: { text: string; price: boolean }[] = [];
  const managed = rows(distribution?.models).find(model => str(model.id) === str(modelId ?? route?.model ?? price?.model));
  if (distribution?.state === "unavailable" && (route || price || distributed)) checks.push({ text: "分发状态不可用，暂无法核对，请刷新后检查节点分发。", price: false });
  else if (distribution && distribution.state !== "disabled") {
    if (distributed && (!route || route.enabled === false)) checks.push({ text: "当前快照已收录，但本地路由缺失或停用，请在模型接入配置中核对路由。", price: false });
    const managedFailure = managedPriceState(price, managed);
    if (managedFailure) checks.push({ text: managedFailure, price: true });
    if (!managed && route && route.enabled !== false && !distributed) checks.push({ text: "路由已启用，但当前分发快照未收录，请核对节点分发配置并刷新。", price: false });
  }
  if (distribution?.state !== "unavailable" && !managedPriceState(price, managed) && !str(managed?.pricing_ref).startsWith("price:") && route && route.enabled !== false && (!price || price.enabled === false) && price?.mode !== "free") checks.push({ text: `${price ? "售价已停用" : "未配置售价"}，当前免费。如需收费，请设置售价。`, price: true });
  return checks;
}

interface ModelPricesProps {
  embedded?: boolean;
  onModelDetailChange?: (model?: string) => void;
  onGuardrailReturn?: () => void;
  refreshVersion?: number;
  summary?: Row;
  summaryPending?: boolean;
  channel?: string;
  model?: string;
  detailQuery?: Record<string, string>;
}

export function ModelPricesPage({ onModelDetailChange, onGuardrailReturn, embedded, summary, summaryPending = false, channel, model: scopeModel, refreshVersion, detailQuery = {} }: ModelPricesProps = {}) {
  const { data, loading, error, code, refresh } = useResourceRead("product/prices", true);
  const priceDenied = !data && code === "permission_denied";
  useEffect(() => { if (refreshVersion) refresh(); }, [refreshVersion]);
  // Access filters use access_* keys: the usage tab on the same route already owns channel, model, sort and paging.
  const [route, patchRoute] = useQuery();
  const listOf = (key: string) => route[key]?.split(",").filter(Boolean) ?? [];
  const historyOnly = route.access_history === "1", needsCheck = route.access_check === "1";
  const routeState = ["enabled", "disabled", "missing"].includes(route.access_route) ? route.access_route : "";
  const search = route.access_q || "";
  const selectedChannels = listOf("access_channels"), selectedModes = listOf("access_modes"), selectedStates = listOf("access_states");
  const sort = parseUrlSort(route.access_sort);
  const list = (values: string[]) => values.join(",") || undefined;
  const setChannels = (values: string[]) => patchRoute({ access_channels: list(values) });
  const setModes = (values: string[]) => patchRoute({ access_modes: list(values) });
  const setSort = (next: TableSort) => patchRoute({ access_sort: urlSort(next) });
  const setStatusFilter = (next: { history?: boolean; check?: boolean; route?: string; states?: string[] }) => patchRoute({
    access_history: next.history ? "1" : undefined, access_check: next.check ? "1" : undefined,
    access_route: next.route || undefined, access_states: list(next.states ?? []) });
  const current = { history: historyOnly, check: needsCheck, route: routeState, states: selectedStates };
  const setStates = (states: string[]) => setStatusFilter({ ...current, states });
  const [searchDraft, setSearchDraft] = useState(search);
  useEffect(() => { setSearchDraft(value => value.trim() === search ? value : search); }, [search]);
  useEffect(() => {
    if (searchDraft.trim() === search) return;
    const timer = setTimeout(() => patchRoute({ access_q: searchDraft.trim() || undefined }), 300);
    return () => clearTimeout(timer);
  }, [searchDraft, search]);
  const [detailModel, setDetailModel] = useState<string>();
  const selectDetail = (model?: string) => { setDetailModel(model); onModelDetailChange?.(model); };
  useEffect(() => { if (embedded && data) { setDetailModel(modelDetailSelection(detailQuery)); if (detailQuery.view === "usage") setGuardrailDetail(false); } }, [embedded, detailQuery.record, detailQuery.view, !!data]);
  const [guardrailDetail, setGuardrailDetail] = useState(false);
  const returnFromGuardrail = () => { setGuardrailDetail(false); if (detailModel) onModelDetailChange?.(detailModel); onGuardrailReturn?.(); };
  const closeGuardrail = () => { setGuardrailDetail(false); selectDetail(undefined); onGuardrailReturn?.(); };
  useEffect(() => {
    if (getActiveTarget().version === "v1" && detailQuery.view !== "usage" && detailQuery.feature === "guardrail" && scopeModel && data) {
      setDetailModel(scopeModel);
      setGuardrailDetail(true);
    }
  }, [detailQuery.feature, detailQuery.view, scopeModel, !!data]);
  useEffect(() => { if (!data) setDetailModel(undefined); }, [data]);
  const [editor, setEditor] = useState<FormSpec>();
  const prices = new Map(rows(data?.items ?? data?.prices).map((p) => [str(p.model), p]));
  const routes = new Map(rows(data?.routes).map((r) => [str(r.model), r]));
  const distribution = data?.distribution ? object(data.distribution) : undefined;
  const distributed = new Map(rows(distribution?.models).map(item => [str(item.id), item]));
  const signals = getActiveTarget().version === "v1" && data?.model_signals ? object(data.model_signals) : undefined;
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
    accessChecks(routes.get(id), prices.get(id), distribution, distributed.has(id), !data, id),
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
        <button type="button" className="text-primary hover:underline focus-visible:outline focus-visible:outline-2" onClick={() => selectDetail(model)}>{model}</button>
        {distributed.get(model)?.display_name && <small className="text-muted-foreground"> · {str(distributed.get(model)?.display_name)}</small>}
        {route && route.enabled !== false && <StatusBadge tone="success">路由启用</StatusBadge>}
        {!route && data && <small className="text-muted-foreground"> · 暂无路由</small>}
        {route?.enabled === false && <small className="text-muted-foreground"> · 路由已停用</small>}
      </span>
    </TableText> },
    ...(signals ? [{ id: "recent_signal", header: "近 10 分钟可用性", cell: ({model}: {model: string}) => <TableText>{str(object(signals[model]).signal) || "暂无数据"}</TableText> }] : []),
    { id: "channel", filter: {options: Object.entries(channels), values: selectedChannels, onChange: setChannels}, header: "接入渠道", cell: ({route}) => <span className="inline-flex items-center gap-2"><ProviderIcon vendor={str(route?.channel)} size={16} />{channelName(route?.channel)}</span> },
    ...(embedded ? [
      { id: "request_count", sortable: true, header: "期间请求数", align: "end" as const, cell: ({model}: {model:string}) => formatCount(requests(model)) },
      { id: "total_tokens", sortable: true, header: "已知 Token", align: "end" as const, cell: ({model}: {model:string}) => formatCount(usage.get(model)?.total_tokens) },
    ] : []),
    { id: "price", filter: {options: [...Object.entries(modes),["missing","未配置"]], values: selectedModes, onChange: setModes}, align: "end", header: "客户售价", cell: ({price,route,model}) => distribution?.state === "unavailable" ? "分发状态不可用，当前计费待核对" : managedPriceState(price, distributed.get(model)) || (price?.mode === "free" ? "免费" : price ? <TableText>
      {priceText(price)} ·
      <small className="text-muted-foreground">{modes[str(price.mode)]}{price.enabled === false && " · 当前免费"}</small>
    </TableText> : route ? "默认免费" : "—") },
    { id: "pricing_ref", header: "当前价格引用", cell: ({price,model}) => { const ref = currentPriceReference(price, model); return ref.startsWith("price:") ? <TableText>{ref}</TableText> : <span className="text-muted-foreground" title={ref}>未启用</span>; } },
    { id: "distributed_pricing_ref", header: "分发价格引用", cell: ({model}) => <TableText>{!distribution || distribution.state === "disabled" ? "未启用节点分发" : distribution.state !== "active" ? "状态不可用" : !distributed.has(model) ? "当前快照未收录" : str(distributed.get(model)?.pricing_ref) || "未记录"}</TableText> },
    { id: "max", sortable: true, align: "end", header: "单次上限", cell: ({price}) =>
      price && price.mode !== "free" ? credits(price.max_charge) + " 积分" : "—" },
    { id: "enabled", filter: {options: [["enabled","已启用"],["disabled","已停用"],["missing","未配置"]], values: selectedStates, onChange: setStates}, header: "售价状态", cell: ({price}) => <StatusBadge tone={!data ? "neutral" : !price ? "warning" : price.enabled ? "success" : "neutral"}>{!data ? "未读取" : !price ? "未配置" : price.enabled ? "已启用" : "已停用"}</StatusBadge> },
    ...(distribution ? [{ id: "distribution", header: "分发快照", cell: ({model}: {model: string}) => distribution.state === "unavailable" ? "状态不可用" : distributed.has(model) ? `已收录 · 模型 v${str(distributed.get(model)?.version)} · 快照序列 ${str(distribution.sequence)}` : distribution.state === "disabled" ? "未启用" : "未收录" }] : []),
    { id: "actions", fixed: true, header: "操作", cell: ({price, route, model}) => !price && !route ? <span className="text-muted-foreground">{data ? distributed.has(model) ? "待配置路由" : isHistoryOnly(model) ? "仅历史用量" : "状态待确认" : "售价不可用"}</span> :
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditor(priceForm(price ?? { model }, [modelOption(model)], str(distributed.get(model)?.pricing_ref)))}>{price ? "编辑售价" : "设置售价"}</Button>
        {route && (model === "qwen3.7-plus" ? <span className="text-muted-foreground">内置接入</span> : <ModelAccessLink model={model} />)}
      </div> },
  ];
  const detailChecks = detailModel ? accessChecks(routes.get(detailModel), prices.get(detailModel), distribution, distributed.has(detailModel), checksPending, detailModel) : [];
  const detailPrice = detailModel ? prices.get(detailModel) : undefined;
  const detailRoute = detailModel ? routes.get(detailModel) : undefined;
  const detailUsage = detailModel ? usage.get(detailModel) : undefined;
  const currentBilling = managedPriceState(detailPrice, detailModel ? distributed.get(detailModel) : undefined) || (!data || error || distribution?.state === "unavailable" || !detailRoute ? "无法确定" :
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
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              className="h-8 w-52 min-w-0 max-w-full"
            />

          </div>
        </ListToolbar>}>
        {embedded && data && <div className="flex flex-wrap gap-2" role="group" aria-label="模型状态快捷筛选">
          <Button size="sm" variant="outline" aria-pressed={!historyOnly && !needsCheck && !routeState && !selectedStates.length} className={!historyOnly && !needsCheck && !routeState && !selectedStates.length ? "border-primary/35 bg-primary/10 text-primary" : undefined} onClick={() => setStatusFilter({})}>全部模型 {models.length}</Button>
          <Button size="sm" variant="outline" aria-pressed={needsCheck} disabled={checksPending}
            className={needsCheck ? "border-primary/35 bg-primary/10 text-primary" : undefined}
            onClick={() => setStatusFilter({ ...current, check: !needsCheck, history: false })}>
            待核对 {checksPending ? "—" : models.filter(id => checksFor(id).length > 0).length}
          </Button>
          <Button size="sm" variant="outline" aria-pressed={historyOnly} disabled={historyPending} className={historyOnly ? "border-primary/35 bg-primary/10 text-primary" : undefined} onClick={() => setStatusFilter({ ...current, history: !historyOnly, check: false })}>仅历史用量 {historyPending ? "—" : models.filter(isHistoryOnly).length}</Button>
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-muted/40 p-1">
            <span className="px-2 text-xs text-muted-foreground">路由</span>
            {[["enabled", "路由启用"], ["disabled", "路由已停用"], ["missing", "暂无路由"]].map(([value, label]) =>
              <Button key={value} size="sm" variant="outline" className={routeState === value ? "border-primary/35 bg-primary/10 text-primary" : undefined} aria-pressed={routeState === value} onClick={() => setStatusFilter({ ...current, route: routeState === value ? "" : value })}>{label} <span className="text-xs tabular-nums opacity-70">{models.filter(id => routeStatus(id) === value).length}</span></Button>)}
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-muted/40 p-1">
            <span className="px-2 text-xs text-muted-foreground">售价</span>
            {[["missing", "售价缺失"], ["disabled", "售价停用"]].map(([value, label]) =>
              <Button key={value} size="sm" variant="outline" className={selectedStates.includes(value) ? "border-primary/35 bg-primary/10 text-primary" : undefined} aria-pressed={selectedStates.includes(value)} onClick={() => setStates(selectedStates.includes(value) ? [] : [value])}>{label} <span className="text-xs tabular-nums opacity-70">{models.filter(id => availability(prices.get(id)) === value).length}</span></Button>)}
          </div>
          {(historyOnly || needsCheck || routeState || selectedStates.length > 0) && <Button size="sm" variant="ghost" onClick={() => setStatusFilter({})}>清除状态筛选</Button>}
        </div>}
        {!priceDenied && !(embedded && historyOnly) && <p role="note" className="text-xs text-muted-foreground">受管分发模型要求已启用且版本匹配的售价，否则拒绝调用。未受管模型保持原计费规则。</p>}
        {historyOnly && historyPending && <p role="status" className="text-sm text-muted-foreground">正在等待用量和模型信息确认，暂无法筛选仅历史用量。</p>}
        {loading && !data && <DeferredLoading><p role="status">正在读取售价…</p></DeferredLoading>}
        {priceDenied ? <ListEmpty title="当前账号无权查看模型接入与售价" description={embedded ? "模型售价仅平台超级管理员可查看和配置。可切换到「用量分析」查看本租户用量。" : "模型售价仅平台超级管理员可查看和配置。"} /> : <RequestNotification message={error} retained={!!data} onRetry={refresh}/>}
        {!priceDenied && (data || hasUsage) && <DataTable columnEditor={prefs.editor} sorting={{ value: sort, onChange: setSort }} rows={records}
          rowOffset={(paging.pagination.page - 1) * paging.pagination.pageSize}
          columns={prefs.visibleColumns} sizing={prefs.sizing} rowKey={row => row.model}
          empty={!error && !(historyOnly && historyPending) && <ListEmpty title={models.length ? "没有符合条件的模型" : "暂无模型或售价"} />} />}
      </ListPage>
      {detailModel && !guardrailDetail && <RightDrawer title="模型详情" description={detailModel} onClose={() => selectDetail(undefined)}
        footer={<Button asChild><Link to="/$module" params={{module:"billing"}} search={{
          ...Object.fromEntries(["date_from","date_to","user_id","tenant_id","user_name","channel","request_id","status"].filter(key => detailQuery[key]).map(key => [key, detailQuery[key]])),
          model: detailModel,
          ...(getActiveTarget().version === "v1" ? { source: "model-prices-list" } : {}),
        }}>查看调用账单</Link></Button>}>
        <div className="grid gap-5">

          {loading && <p role="status" className="text-sm text-muted-foreground">正在刷新模型信息…</p>}
          {embedded && <section className="grid gap-2 border-b pb-3" aria-label="接入检查">
            {signals && <ModelSignalDetails signal={object(signals[detailModel])} />}
          <h3 tabIndex={0} className="text-sm font-semibold focus-visible:outline focus-visible:outline-2">接入检查</h3>
            {isHistoryOnly(detailModel) ? <p className="text-sm text-muted-foreground">该模型在所选期间有调用记录，目前没有路由、分发或售价。历史结算以原模型 ID 的调用账单为准。</p> : historyPending && !detailRoute && !detailPrice && !distributed.has(detailModel) ? <p className="text-sm text-muted-foreground">模型接入信息尚未确认，请刷新后核对。</p> : detailChecks.length ? detailChecks.map(check => (
              <div key={check.text} className="grid gap-2 text-sm">
                <p>{check.text}</p>
                {check.price && (detailRoute || detailPrice) && <Button size="sm" variant="outline" className="justify-self-start"
                  disabled={checksPending}
                  onClick={() => {
                    const spec = priceForm(detailPrice ?? { model: detailModel }, [modelOption(detailModel)], str(distributed.get(detailModel)?.pricing_ref));
                    selectDetail(undefined);
                    setEditor(spec);
                  }}>设置售价</Button>}
              </div>
            )) : <p className="text-sm text-muted-foreground">当前配置未发现待核对项。</p>}
            {!hasUsage && <p className="text-sm text-muted-foreground">用量尚未读取，暂无法判断历史调用。</p>}
          </section>}
          <h3 tabIndex={0} className="text-sm font-semibold focus-visible:outline focus-visible:outline-2">接入状态</h3><Facts columns={2} entries={[
            ["公开名称", str(distributed.get(detailModel)?.display_name) || "未记录"],
            ["公开模型 ID", detailModel],
            ["接入渠道", routes.has(detailModel) ? channelName(routes.get(detailModel)?.channel) : "未记录"],
            ["路由", !data ? "未读取" : !routes.has(detailModel) ? "暂无路由" : routes.get(detailModel)?.enabled === false ? "已停用" : "已启用"],
            ["分发快照", !data ? "未读取" : !distribution ? "当前未启用节点分发" : distribution.state === "unavailable" ? "状态不可用" : distributed.has(detailModel) ? `已收录 · 模型 v${str(distributed.get(detailModel)?.version)} · 快照序列 ${str(distribution.sequence)}` : distribution.state === "disabled" ? "当前未启用节点分发" : "当前快照未收录"],
          ]} /><h3 className="border-t pt-4 text-sm font-semibold">客户售价</h3><Facts columns={2} entries={[
            ["客户售价状态", !data ? "未读取" : !prices.has(detailModel) ? "未配置" : prices.get(detailModel)?.enabled === false ? "已停用" : "已启用"],
            ["当前计费方式", currentBilling],
            ["配置售价", detailPrice ? priceText(detailPrice) : "未配置"],
            ["供应商采购成本", "未知"],
            ["采购成本币种", "未知"],
            ["单次上限", detailPrice && detailPrice.mode !== "free" && detailPrice.max_charge != null ? credits(detailPrice.max_charge) + " 积分" : "—"],
            ["当前价格引用", currentPriceReference(detailPrice, detailModel)],
            ["分发价格引用", !distribution || distribution.state === "disabled" ? "未启用节点分发" : distribution.state !== "active" ? "状态不可用" : !distributed.has(detailModel) ? "当前快照未收录" : str(distributed.get(detailModel)?.pricing_ref) || "未记录"],
            ["模型定位", getActiveTarget().version === "v1" ? <ModelReference id={detailModel}>查看模型接入</ModelReference> : <Link to="/$module" params={{module:"system-models"}} search={{view:"access",model:detailModel}}>查看模型接入</Link>],
            ["配置计费方式", detailPrice ? modes[str(detailPrice.mode)] || "未知" : "未配置"],

          ]} />
          {getActiveTarget().version === "v1" && <section className="grid gap-3 border-t pt-4" aria-label="模型防护策略">
            <h3 className="text-sm font-semibold">防护策略</h3>
            <Facts columns={2} entries={[
              ["分发策略引用", str(distributed.get(detailModel)?.guardrail_policy_ref) || "未记录"],
              ["策略模式", guardrailMode(str(object(distributed.get(detailModel)?.guardrail_policy).ref) === str(distributed.get(detailModel)?.guardrail_policy_ref) && str(distributed.get(detailModel)?.guardrail_policy_ref) ? object(distributed.get(detailModel)?.guardrail_policy).mode : undefined)],
            ]} />
            <Button variant="outline" className="justify-self-start" onClick={() => setGuardrailDetail(true)}>查看防护策略</Button>
          </section>}
          {getActiveTarget().version === "v1" && <section className="grid gap-3 border-t pt-4" aria-label="历史价格与调用趋势">
            <h3 className="text-sm font-semibold">历史价格与调用趋势</h3>
            <div className="grid min-w-0 gap-3">
              {rows(summary?.daily_pricing).filter(row=>str(row.model_id)===detailModel).map(row=><HistoricalPricingEntry key={[row.date,row.model_id,row.model_version,row.pricing_ref,row.price_revision].map(str).join(":")} row={row} query={detailQuery} />)}
              {!rows(summary?.daily_pricing).some(row=>str(row.model_id)===detailModel) && <p className="text-sm text-muted-foreground">所选期间暂无历史价格分组</p>}
            </div>
          </section>}
          {getActiveTarget().version === "v1" && <section className="grid gap-3 border-t pt-4" aria-label="异常与审核命中">
            <h3 className="text-sm font-semibold">异常与审核命中</h3>
            <p className="text-sm text-muted-foreground">调用结算异常与审核风险分别统计。审核看板展示检测样本量、技术失败和未判定记录。</p>
            <Button variant="outline" asChild><Link to="/$module" params={{module:"audit-dashboard"}} search={{start_date:detailQuery.date_from,end_date:detailQuery.date_to,model_id:detailModel,audit_source:"all",dimension:"all",scenario:"all"}}>查看同期间模型审核</Link></Button>
          </section>}
          <h3 className="border-t pt-4 text-sm font-semibold">用量</h3><p className="text-xs text-muted-foreground">{detailQuery.date_from || "未指定"} 至 {detailQuery.date_to || "未指定"} · 北京时间</p><Facts entries={[
            ["期间请求数", formatCount(requests(detailModel))],
            ["已知 Token", formatCount(detailUsage?.total_tokens)],
            ["Token 记录覆盖率", detailUsage?.coverage_pct == null ? "未记录" : percent(detailUsage?.coverage_pct)],
          ]} />

        </div>
      </RightDrawer>}
      {detailModel && guardrailDetail && getActiveTarget().version === "v1" && <RightDrawer title="模型防护策略" description={detailModel} onClose={closeGuardrail}
        footer={<Button variant="outline" onClick={returnFromGuardrail}>返回模型详情</Button>}>
        <GuardrailDetails model={distributed.get(detailModel)} distribution={distribution} loading={loading} error={error} />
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

export function guardrailMode(mode: unknown) {
  return ({observe: "仅观察", enforce: "强制拦截", off: "已关闭"} as Record<string,string>)[str(mode)] || "未确认";
}

export function GuardrailDetails({model, distribution, loading, error}: {model?: Row; distribution?: Row; loading?: boolean; error?: string}) {
  if (loading) return <p role="status">正在读取防护策略…</p>;
  if (error) return <p role="alert">{error}</p>;
  if (!distribution || distribution.state === "disabled") return <p>未启用节点分发，暂无可确认的模型防护关联。</p>;
  if (distribution.state !== "active") return <p>分发状态不可用，无法确认模型防护关联。</p>;
  if (!model) return <p>当前授权快照未收录该模型。</p>;
  const policy = object(model.guardrail_policy);
  const ref = str(model.guardrail_policy_ref);
  const matched = !!ref && str(policy.ref) === ref;
  return <div className="grid min-w-0 gap-5">
    <div className="[&>dl]:grid-cols-2 max-[340px]:[&>dl]:grid-cols-1 [&_dd]:[overflow-wrap:anywhere]">
    <Facts columns={2} entries={[
      ["策略模式", matched ? guardrailMode(policy.mode) : "未确认"],
      ["防护配置", !matched ? "未确认" : policy.available === true ? "配置就绪" : policy.mode === "off" ? "策略已关闭，不可用" : policy.configured === false ? "策略未登记" : "未就绪"],
      ["策略引用", ref || "未记录"],
      ["策略版本", matched ? str(policy.version) || "未登记" : "未确认"],
      ["模型版本", model.version == null ? "未记录" : `v${str(model.version)}`],
      ["快照序列", str(distribution.sequence) || "未记录"],
      ["配置来源", matched && policy.source === "business_configuration" ? "业务端策略配置" : "未确认"],
      ["配置状态", !ref ? "缺少策略引用" : !matched ? str(policy.ref) ? "策略引用不符，无法确认" : "未确认" : policy.configured === true ? "已登记" : policy.configured === false ? "未登记" : "未确认"],
    ]} />
    </div>
    <section className="grid gap-2 border-t pt-4 text-sm" aria-label="模式说明">
      <h3 className="font-semibold">模式说明</h3>
      <p>{!matched ? "当前策略尚未确认。" : policy.mode === "observe" ? "仅观察会记录风险，检测结果明确时仍可交付。检测失败或结果不明时，停止交付。" : policy.mode === "enforce" ? "强制拦截仅交付检测正常的结果。发现风险、检测失败或结果不明时，停止交付。" : policy.mode === "off" ? "策略已关闭，受管调用不可用。" : "当前策略模式尚未确认。"}</p>
    </section>
    <section className="grid gap-2 border-t pt-4 text-sm"><h3 className="font-semibold">受管文本推理</h3>
      <dl className="grid gap-3"><div><dt className="text-xs text-muted-foreground">输入</dt><dd>当前用户文本、混合上下文分别检查。</dd></div>
      <div><dt className="text-xs text-muted-foreground">输出</dt><dd>模型文本在交付前检查。流式输出先缓冲再检查。</dd></div></dl>
    </section>
    <p className="text-sm text-muted-foreground">按节点快照中的模型引用匹配业务端策略，无默认策略兜底。配置就绪不代表检测通过。</p>
  </div>;
}

export function historicalPricingSearch(query: Record<string,string>, row: Row) {
  return {
    ...Object.fromEntries(["user_id","tenant_id","user_name","channel","request_id","status","return_account_id","return_account_tenant","return_account_query"].filter(key=>query[key]).map(key=>[key,query[key]])),
    model: str(row.model_id), date_from: str(row.date), date_to: str(row.date),
    pricing_ref: row.pricing_ref == null ? undefined : str(row.pricing_ref),
    price_revision: row.price_revision == null ? undefined : str(row.price_revision),
    model_return_query: JSON.stringify(modelReturnScope(query)),
    source: "model-prices-list",
  };
}

export function HistoricalPricingEntry({row, query}: {row: Row; query: Record<string,string>}) {
  return <section className="grid min-w-0 gap-3 rounded-lg border p-3" aria-label={str(row.date) + " 历史价格"}>
    <Link className="w-fit text-sm font-medium text-primary hover:underline" to="/$module" params={{module:"billing"}} search={historicalPricingSearch(query,row)}>{str(row.date)} · 查看账单</Link>
    <Facts columns={2} entries={[
      ["调用数",str(row.calls ?? "未知")], ["实扣积分",str(row.charged_points ?? "未知")],
      ["异常请求数",str(row.failed_calls ?? "未知")], ["价格版本",str(row.price_revision ?? "未知")],
    ]} />
    <details className="min-w-0 border-t pt-3 [&_dd]:break-all"><summary className="cursor-pointer text-sm font-medium">版本、售价与采购信息</summary><Facts columns={2} entries={[
      ["模型版本",str(row.model_version ?? "未知")], ["供应商故障数","未知"],
      ["调用价格引用",str(row.pricing_ref || "未记录")], ["调用时售价",priceText(object(row.price_snapshot))],
      ["采购成本","未知"], ["采购成本币种","未知"],
    ]} /></details>
  </section>;
}

export function modelDetailSelection(query: Record<string,string>) {
  return query.view === "usage" ? undefined : query.record || undefined;
}

const modelReturnKeys = ["model","date_from","date_to","user_id","tenant_id","user_name","channel","request_id","status","return_account_id","return_account_tenant","return_account_query"];
function modelReturnScope(query: Record<string,string>) {
  return Object.fromEntries(modelReturnKeys.filter(key=>typeof query[key] === "string" && query[key]).map(key=>[key,query[key]]));
}
export function modelPricingReturnSearch(query: Record<string,string>) {
  if (query.source === "model-prices-list" && query.model_return_query) {
    let restored: Record<string,string> = {};
    try { restored = modelReturnScope(JSON.parse(query.model_return_query)); } catch { /* Invalid navigation context uses the current scope. */ }
    return {...restored, ...(query.model ? {record:query.model} : {}),view:"access"};
  }
  return {...modelReturnScope(query), ...(query.source === "model-prices-list" && query.model ? {record:query.model} : {}),view:query.source === "model-prices-list" ? "access" : "usage"};
}

export function ModelSignalDetails({ signal }: { signal: Row }) {
  const count = (value: unknown) => value == null ? "—" : String(value);
  return <section className="grid min-w-0 gap-2 border-t pt-4"><h3 className="text-sm font-semibold">近 10 分钟可用性</h3><Facts columns={2} entries={[
    ["调用信号", str(signal.signal) || "暂无数据"],
    ["请求样本", count(signal.total)],
    ["成功", signal.total == null || signal.failures == null ? "—" : count(Number(signal.total) - Number(signal.failures))],
    ["上游故障", count(signal.fault_count)],
    ["超时", count(signal.timeout_count)],
    ["限流", count(signal.rate_limited_count)],
  ]} /><p className="text-xs text-muted-foreground">信号反映近期调用结果；上架与授权以接入状态为准。暂无数据表示数据源未提供信号；普通可能没有样本或样本较少，不能证明持续稳定。审核失败不计为模型故障。</p></section>;
}
