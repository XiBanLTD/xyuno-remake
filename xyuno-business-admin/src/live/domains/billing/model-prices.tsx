import { RequestNotification } from "../../shared/lists/request-notification";
import { useTableColumns } from "@/lib/table-columns";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { ListPagination } from "../../shared/lists/list-pagination";
import { useLocalListPaging } from "../../shared/lists/local-list-paging";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProviderIcon, DataTable, ListPage, type DataColumn, type TableSort } from "@xinyuzhou/admin-ui";
import { rows, str, type Row } from "../../infra/api";
import { ModelAccessLink } from "./model-access-link";
import { ActionDialog } from "../../shared/action-dialog";
import { priceForm, type FormSpec } from "../../shared/operations/forms";
import { ListEmpty } from "../../shared/lists/list-layout";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { channels, channelName, credits, modes, priceText } from "./billing-display";
import { useResourceRead } from "../../infra/resource";

const modelOrder = new Intl.Collator("zh-CN", { numeric: true });

interface ModelPricesProps {
  embedded?: boolean;
  summary?: Row;
  channel?: string;
  model?: string;
}

export function ModelPricesPage({ embedded, summary, channel, model: scopeModel }: ModelPricesProps = {}) {
  const { data, loading, error, refresh } = useResourceRead("product/prices", true);
  const [search, setSearch] = useState("");
  const [selectedChannels, setChannels] = useState<string[]>([]);
  const [selectedModes, setModes] = useState<string[]>([]);
  const [selectedStates, setStates] = useState<string[]>([]);
  const [sort, setSort] = useState<TableSort>(null);
  const [editor, setEditor] = useState<FormSpec>();
  const prices = new Map(rows(data?.items ?? data?.prices).map((p) => [str(p.model), p]));
  const routes = new Map(rows(data?.routes).map((r) => [str(r.model), r]));
  const usage = new Map(rows(summary?.by_model).map(group => [str(group.key), group]));
  const hasUsage = Array.isArray(summary?.by_model);
  const scopeChannels = channel?.split(",").filter(Boolean) ?? [];
  const matchesScope = (id: string) => (!scopeModel || id === scopeModel) &&
    (!scopeChannels.length || scopeChannels.includes(str(routes.get(id)?.channel) || "unknown") || usage.has(id));
  const models = [...new Set([...routes.keys(), ...prices.keys(), ...usage.keys()])].filter(matchesScope).sort();
  const requests = (id: string) => usage.get(id)?.request_count ?? (hasUsage ? 0 : null);
  const formatCount = (value: unknown) => value == null ? "—" : BigInt(String(value)).toLocaleString("zh-CN");
  const availability = (price: Row | undefined) => !price ? "missing" : price.enabled ? "enabled" : "disabled";
  const visible = models.filter(
    (model) =>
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
  const paging = useLocalListPaging(visible, JSON.stringify([search, selectedChannels, selectedStates, selectedModes, sort, channel, scopeModel]));
  const modelOption = (model: string) => {
    const route = routes.get(model);
    const channel = str(route?.channel) || "unknown";
    return { model, channel, channelLabel: channelName(channel), label: model + (route?.enabled === false ? "（路由已停用）" : "") };
  };
  const unpriced = [...routes.keys()].filter(model => !prices.has(model)).map(modelOption);
  const records = paging.items.map(model => ({ model, price: prices.get(model), route: routes.get(model) }));
  const columns: DataColumn<(typeof records)[number]>[] = [
    { id: "model", sortable: true, header: "公开模型", cellClassName: "font-medium", cell: ({model, route}) => <TableText>
      {model}{!route && data && <small className="text-muted-foreground"> · 暂无路由</small>}{route?.enabled === false && <small className="text-muted-foreground"> · 路由已停用</small>}
    </TableText> },
    { id: "channel", filter: {options: Object.entries(channels), values: selectedChannels, onChange: setChannels}, header: "接入渠道", cell: ({route}) => <span className="inline-flex items-center gap-2"><ProviderIcon vendor={str(route?.channel)} size={16} />{channelName(route?.channel)}</span> },
    ...(embedded ? [
      { id: "request_count", sortable: true, header: "期间请求数", align: "end" as const, cell: ({model}: {model:string}) => formatCount(requests(model)) },
      { id: "total_tokens", sortable: true, header: "已知 Token", align: "end" as const, cell: ({model}: {model:string}) => formatCount(usage.get(model)?.total_tokens) },
    ] : []),
    { id: "price", filter: {options: [...Object.entries(modes),["missing","默认免费（未配置）"]], values: selectedModes, onChange: setModes}, align: "end", header: "客户售价", cell: ({price,route}) => price ? <TableText>
      {priceText(price)} ·
      <small className="text-muted-foreground">{modes[str(price.mode)]}{price.enabled === false && " · 当前免费"}</small>
    </TableText> : route ? "默认免费" : "—" },
    { id: "max", sortable: true, align: "end", header: "单次上限", cell: ({price}) =>
      price && price.mode !== "free" ? credits(price.max_charge) + " 积分" : "—" },
    { id: "enabled", filter: {options: [["enabled","已启用"],["disabled","已停用"],["missing","未配置"]], values: selectedStates, onChange: setStates}, header: "售价状态", cell: ({price}) => <StatusBadge tone={!data ? "neutral" : !price ? "warning" : price.enabled ? "success" : "neutral"}>{!data ? "未读取" : !price ? "未配置" : price.enabled ? "已启用" : "已停用"}</StatusBadge> },
    { id: "actions", fixed: true, header: "操作", cell: ({price, route, model}) => !price && !route ? <span className="text-muted-foreground">{data ? "仅历史记录" : "售价不可用"}</span> :
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditor(priceForm(price ?? { model }, [modelOption(model)]))}>{price ? "编辑售价" : "设置售价"}</Button>
        {route && (model === "qwen3.7-plus" ? <span className="text-muted-foreground">内置接入</span> : <ModelAccessLink model={model} />)}
      </div> },
  ];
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
        <p role="note" className="rounded-md border bg-muted/30 p-3 text-sm">未配置或未启用售价时，调用按免费结算。</p>
        {loading && !data && <DeferredLoading><p role="status">正在读取售价…</p></DeferredLoading>}
        <RequestNotification message={error} retained={!!data} onRetry={refresh}/>
        {(data || hasUsage) && <DataTable columnEditor={prefs.editor} sorting={{ value: sort, onChange: setSort }} rows={records}
          rowOffset={(paging.pagination.page - 1) * paging.pagination.pageSize}
          columns={prefs.visibleColumns} sizing={prefs.sizing} rowKey={row => row.model}
          empty={!error&&<ListEmpty title={models.length ? "没有符合条件的模型" : "暂无模型或售价"} />} />}
      </ListPage>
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
