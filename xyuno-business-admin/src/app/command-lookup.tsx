import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { useAdmin } from "@/live/auth/session";
import { adminRequest, object, rows, str, type Row } from "@/live/infra/api";
import { getActiveTarget } from "@/live/infra/target";

type Found = { key: string; label: string; detail: string; module: string; search: Record<string, string> };
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const accountId = /^acc_[\w-]{1,120}$/;
const modelId = /^[\w.:/-]{2,120}$/;

// Exact ID lookups through the same read endpoints the pages use, so each kind keeps its own permission check.
// A missing record and one outside the operator's scope both yield nothing.
async function lookup(token: string, q: string, profile: Row): Promise<Found[]> {
  const restricted = profile.access === "review_tickets";
  const reads: Promise<Found | undefined>[] = [];
  const quiet = <T,>(read: Promise<T>) => read.catch(() => undefined);
  if (uuid.test(q)) reads.push(quiet(adminRequest(token, "product/work-orders/" + q)).then(order => order && {
    key: "work_order", label: str(order.display_title).trim() || "审核工单", detail: "工单 · #" + q.slice(0, 8),
    module: "work-orders", search: { record: q } }));
  if (!restricted && accountId.test(q)) reads.push(quiet(adminRequest(token, "product/accounts/" + encodeURIComponent(q) + "/summary")).then(account => account && {
    key: "account", label: str(account.name) || q, detail: "客户账号 · " + str(account.tenant_id),
    module: "accounts", search: { record: q, ...(account.tenant_id ? { tenant_id: str(account.tenant_id) } : {}) } }));
  if (profile.role === "superadmin" && modelId.test(q) && !uuid.test(q) && !accountId.test(q)) reads.push(quiet(adminRequest(token, "product/prices")).then(prices => {
    const known = prices && [...rows(prices.routes), ...rows(prices.items ?? prices.prices)].some(row => str(row.model) === q)
      || prices && rows(object(prices.distribution).models).some(row => str(row.id) === q);
    return known ? { key: "model", label: q, detail: "公开模型", module: "system-models", search: { view: "access", model: q } } : undefined;
  }));
  return (await Promise.all(reads)).filter((item): item is Found => !!item);
}

export function CommandLookup({ query, close }: { query: string; close: () => void }) {
  const { token, profile } = useAdmin();
  const navigate = useNavigate();
  const q = query.trim();
  const candidate = getActiveTarget().version === "v1" && q.length >= 2 && (uuid.test(q) || accountId.test(q) || (profile.role === "superadmin" && modelId.test(q)));
  const [result, setResult] = useState<{ q: string; items: Found[] }>();
  useEffect(() => {
    if (!candidate) return;
    let current = true;
    const timer = setTimeout(() => { void lookup(token, q, profile).then(items => { if (current) setResult({ q, items }); }); }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [candidate, q, token]);
  const go = (module: string, search: Record<string, string>) => { void navigate({ to: "/$module", params: { module }, search }); close(); };
  const shortcuts: { key: string; label: string; search: Record<string, string> }[] = profile.access === "review_tickets" ? [] : [
    { key: "mine", label: "我的待办", search: { queue: "mine" } },
    { key: "unknown", label: "结果待核实的工单", search: { states: "unknown" } },
  ];
  const settled = result?.q === q;
  return <>
    {candidate && <CommandGroup heading="按编号查找" forceMount>
      {!settled && <CommandItem forceMount disabled value={"lookup-pending " + q}>正在查找…</CommandItem>}
      {settled && !result.items.length && <CommandItem forceMount disabled value={"lookup-none " + q}>没有找到可查看的记录</CommandItem>}
      {settled && result.items.map(item => <CommandItem forceMount key={item.key} value={"lookup " + item.key + " " + q} onSelect={() => go(item.module, item.search)}>
        <span className="min-w-0 truncate">{item.label}</span><span className="ms-auto text-xs text-muted-foreground">{item.detail}</span>
      </CommandItem>)}
    </CommandGroup>}
    {shortcuts.length > 0 && <CommandGroup heading="快捷入口">
      {shortcuts.map(item => <CommandItem key={item.key} value={item.label} keywords={["工单", "待办"]} onSelect={() => go("work-orders", item.search)}>{item.label}</CommandItem>)}
    </CommandGroup>}
  </>;
}
