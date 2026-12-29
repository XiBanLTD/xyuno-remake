import { useState } from "react";
import { toast } from "sonner";
import { DataTable, ListPage } from "@xinyuzhou/admin-ui";
import { Badge as StatusBadge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { useTableColumns } from "@/lib/table-columns";
import { useResourceRead } from "../../infra/resource";
import { rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ListToolbar } from "../../shared/lists/list-toolbar";
import { ActionDialog } from "../../shared/action-dialog";
import { display } from "../../shared/display";
import { channelNames, kindNames, paymentOfferForm, yuan } from "./payment-offer-form";
const points = (value: unknown) => Number(value ?? 0).toLocaleString("zh-CN");
/** The real-payment offers in force, one row per product and tenant. Only a superadmin can read or publish them. */
export function PaymentOffersPage() {
  const { data, error, loading, refresh } = useResourceRead("product/payment-offers");
  const [editing, setEditing] = useState<Row | "new">();
  const items = rows((data ?? {}).items);
  const prefs = useTableColumns<Row>("business", "payment-offers", [
    { id: "name", header: "商品", cell: offer => <>{str(offer.name)}<span className="ms-2 text-xs text-muted-foreground">{str(offer.sku)}</span></> },
    { id: "kind", header: "类型", cell: offer => kindNames[str(offer.kind)] ?? str(offer.kind) },
    { id: "price", header: "售价（元）", align: "end", cell: offer => yuan(offer.amount_minor) },
    { id: "points", header: "电量与赠电（点）", cell: offer => offer.kind === "membership" ? `${str(offer.days)} 天` : `${points(offer.base_points)} + 首充 ${points(offer.first_bonus_points)} / 普通 ${points(offer.regular_bonus_points)}` },
    { id: "channels", header: "支付渠道", cell: offer => (Array.isArray(offer.channels) ? offer.channels as string[] : []).map(c => channelNames[c] ?? c).join("、") || "未开放" },
    { id: "enabled", header: "状态", cell: offer => <StatusBadge tone={offer.enabled ? "success" : "neutral"}>{offer.enabled ? "上架" : "下架"}</StatusBadge> },
    { id: "revision", header: "版本", align: "end", cell: offer => str(offer.revision) },
    { id: "updated", header: "最近发布", cell: offer => `${str(offer.updated_by)} · ${display(offer.created_at, "created_at")}` },
    { id: "actions", header: "操作", cell: offer => <Button variant="outline" size="sm" onClick={() => setEditing(offer)}>发布新版本</Button> },
  ]);
  return <>
    <ListPage label="支付商品"
      filters={<ListToolbar embedded refresh={refresh} loading={loading} actions={<Button disabled={!data} onClick={() => setEditing("new")}>新增商品</Button>} />}>
      <RequestNotification message={error} retained={!!data} onRetry={refresh} />
      {data && <p className="text-sm text-muted-foreground">只有已配置商户的渠道才会出现在玩家端。月卡的商品编号须与权益页里的会员档位一致。</p>}
      <DataTable columnEditor={prefs.editor} rowOffset={0} rows={items} rowKey={offer => str(offer.tenant_id) + "/" + str(offer.sku)}
        loading={!data && loading && <p className="p-8 text-center text-sm text-muted-foreground" role="status">正在加载…</p>}
        empty={error ? null : <p className="p-8 text-center text-sm text-muted-foreground" role="status">尚未发布支付商品</p>}
        columns={prefs.visibleColumns} sizing={prefs.sizing} />
    </ListPage>
    {editing && data && <ActionDialog drawer spec={paymentOfferForm(editing === "new" ? {} : editing)} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); toast.success("支付商品已发布"); refresh(); }} />}
  </>;
}
