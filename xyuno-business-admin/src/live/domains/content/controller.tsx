import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { MetricLabel } from "../../shared/metrics/metric-help";
import { ContentSize } from "../../shared/metrics/content-size";
import { WorkPreview } from "./preview";
import { display } from "../../shared/display";
import { adminRequest, str, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import type { FormSpec } from "../../shared/forms/model";
import type { QueryPatch } from "../../infra/query";

export const workflowSources: Record<string, string> = { reviews: "publication", creators: "creator", reports: "report", tickets: "support" };
export function LinkedWorkOrder({ module, row, ensureTicket, locked }: { module: string; row: Row; ensureTicket: (id: string) => void; locked: boolean }) {
  const processing = !!workflowSources[module];
  const source = workflowSources[module] || (module === "publications" ? "publication" : "");
  if (!source || row.can_open_work_order === false || (!processing && !row.work_order_id)) return null;
  const caption = module === "tickets" ? "关联审核工单" : processing ? "处理审核工单" : "查看发布审核记录";
  if (module === "tickets" && !row.work_order_id) return row.can_create_work_order === true
    ? <Button size="sm" disabled={locked} onClick={() => ensureTicket(str(row.id))}>{caption}</Button> : null;
  if (!row.work_order_id) return <span className="text-xs text-muted-foreground">审核工单尚未生成</span>;
  if (locked) return <Button size="sm" disabled>{caption}</Button>;
  return <Button size="sm" variant={processing ? "default" : "outline"} asChild><Link to="/$module" params={{ module: "work-orders" }}
    search={{ source, record: str(row.work_order_id) }}>{caption}</Link></Button>;
}
export function useContentOperations({ module, legacy, detail, items, spec, record, setQuery, setError }: {
  module: string; legacy: boolean; detail?: Row; items: Row[]; spec?: FormSpec; record?: string;
  setQuery: (patch: QueryPatch) => void; setError: (message: string) => void;
}) {
  const { token, profile } = useAdmin();
  const [stats, setStats] = useState<Row>();
  useEffect(() => { setStats(undefined); }, [token, module, record]);
  useEffect(() => {
    if (!detail) setStats(undefined);
    const publication =
      detail?.publication_id || (module === "publications" ? detail?.id : null);
    let active = true;
    if (publication && profile.access !== "review_tickets")
      void adminRequest(
        token,
        "product/publications/" +
          encodeURIComponent(str(publication)) +
          "/stats",
      )
        .then((r) => {
          if (active) setStats(r);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [token, detail, module, profile.access, legacy]);
  function move(delta: number) {
    const at = items.findIndex((r) => r.id === detail?.id),
      next = items[at + delta];
    if (next) setQuery({ record: str(next.id) });
  }
  useEffect(() => {
    if (!["reviews", "publications"].includes(module) || spec) return;
    const listener = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        (event.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      if (event.key === "j") {
        event.preventDefault();
        move(1);
      }
      if (event.key === "k") {
        event.preventDefault();
        move(-1);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [module, spec, detail, items]);
  return { stats, move };
}
export function ContentPreview({ module, row, legacy }: { module: "reviews" | "publications"; row: Row; legacy: boolean }) {
  return <div className="grid min-w-0 gap-3">
    {module === "reviews" && <dl className="grid grid-cols-[7rem_1fr] gap-2 rounded-lg border bg-muted/30 p-3 text-sm"><dt className="font-medium">通过时间</dt><dd>{display(row.approved_at, "approved_at")}</dd></dl>}
    {!legacy && <section className="grid gap-2 rounded-lg border bg-muted/30 p-3 sm:grid-cols-[7rem_1fr]">
      <h3 className="text-sm font-medium"><MetricLabel label="内容大小" /></h3>
      <ContentSize value={row.size_summary} detail />
    </section>}
    <WorkPreview row={row} module={module} />
  </div>;
}
