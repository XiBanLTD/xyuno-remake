import { useState } from "react";
import { toast } from "sonner";
import { DataTable, ListPage } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { useTableColumns } from "@/lib/table-columns";
import { useResourceRead } from "../../infra/resource";
import { decimal, rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import { purposeNames, purposePriceForm } from "./purpose-price-form";
const price = (micros: unknown) => decimal(micros).replace(/\.?0+$/, "") || "0";
/** Purpose prices in force: the general rate, the free rate and whether free credit may pay. */
export function PurposePricesPage() {
  const { data, error, loading, refresh } = useResourceRead("product/purpose-prices");
  const [editor, setEditor] = useState(false);
  const policy = (data ?? {}) as Row;
  const short = ((policy.settings ?? {}) as Row).short_memory as Row | undefined;
  const prefs = useTableColumns<Row>("business", "purpose-prices", [
    { id: "purpose", header: "用途", cell: rule => purposeNames[str(rule.purpose)] ?? str(rule.purpose) },
    { id: "model", header: "模型", cell: rule => str(rule.model) },
    { id: "price", header: "通用单价（点）", align: "end", cell: rule => price(rule.price) },
    { id: "free_price", header: "免费单价（点）", align: "end", cell: rule => rule.allow_free ? price(rule.free_price) : "—" },
    { id: "allow_free", header: "免费电量", cell: rule => <StatusBadge tone={rule.allow_free ? "info" : "neutral"}>{rule.allow_free ? "先抵扣" : "不抵扣"}</StatusBadge> },
  ]);
  return <>
    <ListPage label="用途价格"
      filters={<ListToolbar embedded refresh={refresh} loading={loading} actions={<>
        {data && <span className="text-sm text-muted-foreground">当前版本 {str(policy.revision)}{policy.updated_by ? ` · ${str(policy.updated_by)} 于 ${display(policy.effective_at, "created_at")}` : "（尚未发布，不收费）"}</span>}
        <Button disabled={!data} onClick={() => setEditor(true)}>发布新版本</Button>
      </>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      {data && <p className="text-sm text-muted-foreground">短期记忆收费线 {str(short?.charge_below)} 轮，默认周期 {str(short?.default_interval)} 轮。模型上下架与执行路由在服务管理端发布。</p>}
      <DataTable columnEditor={prefs.editor} rowOffset={0} rows={rows(policy.rules)} rowKey={rule => str(rule.purpose) + "/" + str(rule.model)}
        loading={!data && loading && <p className="p-8 text-center text-sm text-muted-foreground" role="status">正在加载…</p>}
        empty={error ? null : <p className="p-8 text-center text-sm text-muted-foreground" role="status">尚未发布用途价格，回合不报价、不收费</p>}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
    </ListPage>
    {editor && data && <ActionDialog drawer spec={purposePriceForm(policy)} onClose={() => setEditor(false)} onSaved={() => { setEditor(false); toast.success("用途价格已发布"); refresh(); }} />}
  </>;
}
