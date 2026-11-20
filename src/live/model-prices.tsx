import { Badge as StatusBadge } from "@/components/shared/ui";
import { TableText } from "@/components/ui/table";
import { ListPagination } from "./list-pagination";
import { useLocalListPaging } from "./local-list-paging";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, ListPage, useTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";
import { rows, str, type Row } from "./api";
import { ActionDialog } from "./components";
import { formSpec } from "./forms";
import { ListEmpty } from "./list-layout";
import { ListToolbar } from "./list-toolbar";
import { channels, channelName, credits, modes, priceText, useBillingRead } from "./billing-display";

export function ModelPricesPage() {
  const { data, loading, error, refresh } = useBillingRead("product/prices");
  const [search, setSearch] = useState("");
  const [channel, setChannel] = useState("");
  const [edit, setEdit] = useState<Row>();
  const prices = new Map(rows(data?.items ?? data?.prices).map((p) => [str(p.model), p]));
  const routes = new Map(rows(data?.routes).map((r) => [str(r.model), r]));
  const models = [...new Set([...routes.keys(), ...prices.keys()])].sort();
  const visible = models.filter(
    (model) =>
      model.toLowerCase().includes(search.trim().toLowerCase()) &&
      (!channel || (routes.get(model)?.channel || "unknown") === channel),
  );
  const paging = useLocalListPaging(visible, JSON.stringify([search, channel]));
  const editor = edit && formSpec("prices", edit.revision ? "编辑" : "新建", edit);
  if (editor) {
    editor.title = edit?.revision ? "编辑客户售价" : "设置客户售价";
    editor.description = "新调用使用启用的售价，历史账单保留当时的价格。";
  }
  const records = paging.items.map(model => ({ model, price: prices.get(model), route: routes.get(model) }));
  const columns: DataColumn<(typeof records)[number]>[] = [
    { id: "model", header: "公开模型", cellClassName: "font-medium", cell: ({model, route}) => <TableText>
      {model}{route?.enabled === false && <small className="text-muted-foreground"> · 路由已停用</small>}
    </TableText> },
    { id: "channel", header: "接入渠道", cell: ({route}) => channelName(route?.channel) },
    { id: "price", header: "客户售价", cell: ({price}) => price ? <TableText>
      {priceText(price)} · 
      <small className="text-muted-foreground">{modes[str(price.mode)]}{price.enabled === false && " · 当前免费"}</small>
    </TableText> : "默认免费" },
    { id: "max", header: "单次上限", cell: ({price}) =>
      price && price.mode !== "free" ? credits(price.max_charge) + " 积分" : "—" },
    { id: "enabled", header: "售价状态", cell: ({price}) => <StatusBadge>{!price ? "未配置" : price.enabled ? "已启用" : "已停用"}</StatusBadge> },
    { id: "actions", fixed: true, header: "操作", cell: ({price, model}) =>
      <Button size="sm" variant="outline" onClick={() => setEdit(price || { model })}>{price ? "编辑" : "设置售价"}</Button> },
  ];
  const prefs = useTableColumns("business", "model-prices", columns);
  return (
    <section className="grid min-w-0 gap-5">
      <ListPage
        description="管理公开模型向客户收取的积分。未配置或未启用售价时，调用按免费结算。"
        actions={<Button onClick={() => setEdit({})}>新建售价</Button>}
        pagination={data && <ListPagination {...paging.pagination} count={paging.items.length} />}
        filters={<ListToolbar embedded columnEditor={prefs.editor} refresh={refresh} loading={loading}>
          <div className="flex flex-wrap items-center gap-3">
            <Input
              aria-label="搜索模型"
              placeholder="搜索公开模型 ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-52"
            />
            <select
              aria-label="接入渠道"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              <option value="">全部渠道</option>
              {Object.entries(channels).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </ListToolbar>}>
        {loading && <p role="status">正在读取售价…</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {data &&
          (visible.length ? (
            <DataTable rows={records} rowOffset={(paging.pagination.page - 1) * paging.pagination.pageSize} columns={prefs.visibleColumns} sizing={prefs.sizing} rowKey={row => row.model} />
          ) : (
            <ListEmpty title={models.length ? "没有符合条件的模型" : "暂无模型或售价"} />
          ))}
      </ListPage>
      {editor && (
        <ActionDialog
          spec={editor}
          onClose={() => setEdit(undefined)}
          onSaved={() => {
            setEdit(undefined);
            toast.success("客户售价已保存");
            refresh();
          }}
        />
      )}
    </section>
  );
}
