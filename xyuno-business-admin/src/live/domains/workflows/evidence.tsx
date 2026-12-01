import { credits } from "../billing/billing-display";
import { useState } from "react";
import { WorkPreview } from "../content/preview";
import { DataView } from "../../shared/data-view";
import { display } from "../../shared/display";
import { TicketMessages } from "../support/ticket-messages";
import { object, rows, str, type Row, type Value } from "../../infra/api";

function Material({ id, asset }: { id: string; asset: Row }) {
  const [failed, setFailed] = useState(false);
  const url = str(asset.url);
  if (failed || !url) return <span className="rounded border px-3 py-2 text-xs text-muted-foreground">{id} · {failed ? "加载失败" : "图片暂不可用"}</span>;
  return <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label={'查看原图 ' + id}>
    <img className="h-24 w-24 rounded-md border object-contain" loading="lazy" referrerPolicy="no-referrer" src={url} alt={id} onError={() => setFailed(true)} />
  </a>;
}
function imageIds(images: Value | undefined): string[] {
  return Array.isArray(images) ? images.map(v => typeof v === "string" ? v : str(object(v).id)).filter(Boolean) : [];
}

function Gallery({ ids, assets }: { ids: string[]; assets: Row }) {
  return <div className="flex flex-wrap items-start gap-2">
    {ids.map((id, i) => <Material key={i + ":" + id + ":" + str(object(assets[id]).url)} id={id} asset={object(assets[id])} />)}
  </div>;
}

export function Evidence({ order }: { order: Row }) {
  const evidence = object(order.evidence), assets = object(order.review_assets);
  if (order.source === "support") return <div className="grid min-w-0 gap-3">
    <section aria-label="客服审核材料" className="grid gap-2 rounded-lg border p-4 text-sm">
      <h2 className="font-semibold">{str(evidence.subject) || "客服审核材料"}</h2>
      <p className="text-muted-foreground">客服状态：{display(evidence.ticket_status, "status")}</p>
    </section>
    <TicketMessages ticketId={str(order.case_id)} messages={rows(evidence.messages)} caption="本轮客服对话" />
  </div>;
  if (order.source === "publication") {
    const ids = [...new Set([...imageIds(evidence.assets), ...Object.keys(assets)])];
    return <section className="grid min-w-0 gap-4" aria-label="送审作品快照">
      <h2 className="font-semibold">送审作品快照</h2>
      {Object.keys(object(evidence.snapshot)).length > 0
        ? <WorkPreview row={{ ...evidence, id: order.case_id, review_assets: assets }} module="reviews" />
        : <p className="rounded-lg border p-4 text-sm text-muted-foreground">此工单缺少送审作品快照。</p>}
      {ids.length > 0 && <details className="rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">作品图片（{ids.length}）</summary>
        <div className="mt-3"><Gallery ids={ids} assets={assets} /></div>
      </details>}
    </section>;
  }
  if (order.source === "generation") return <div className="grid min-w-0 gap-4">
    {(["input", "generated"] as const).map(type => {
      const text = str(evidence[type + "_text"]);
      const ids = imageIds(evidence[type + "_images"]);
      return <section key={type} className="grid min-w-0 gap-3 rounded-lg border p-4">
        <h2 className="font-semibold">{type === "input" ? "用户输入" : "生成结果"}</h2>
        {text.trim() && <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-sm">{text}</p>}
        {ids.length > 0 && <Gallery ids={ids} assets={assets} />}
        {!text.trim() && ids.length === 0 && <p className="text-sm text-muted-foreground">
          {type === "input" ? "本轮未提供用户输入。" : "本轮未提供可发放的生成结果。"}
        </p>}
      </section>;
    })}
  </div>;
  if (order.source === "credit_grant") return <section className="rounded-lg border p-4">
    <h2 className="mb-3 font-semibold">沙箱积分申请</h2>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-words">
      <dt>申请人</dt><dd>{str(evidence.applicant_id)}</dd><dt>目标账号</dt><dd>{str(evidence.account_name)} · {str(order.account_id)}</dd>
      <dt>所属租户</dt><dd>{str(order.tenant_id)}</dd><dt>申请数量</dt><dd>{credits(evidence.amount_microcredits)} 积分</dd>
      <dt>申请原因</dt><dd className="whitespace-pre-wrap">{str(evidence.reason)}</dd>
    </dl></section>;
  if (order.source === "creator") return <section className="rounded-lg border p-4">
    <h2 className="mb-3 font-semibold">创作者申请材料</h2>
    <dl className="grid gap-2 text-sm"><dt className="text-muted-foreground">申请账号</dt><dd>{str(order.account_id)}</dd>
      <dt className="text-muted-foreground">申请说明</dt><dd className="whitespace-pre-wrap break-words">{str(evidence.statement) || "未提供"}</dd>
    </dl></section>;
  if (order.domain === "report") return <section className="rounded-lg border p-4">
    <h2 className="mb-3 font-semibold">举报证据</h2>
    <dl className="grid gap-2 text-sm"><dt className="text-muted-foreground">举报原因</dt><dd className="whitespace-pre-wrap break-words">{str(evidence.reason) || "未提供"}</dd>
      <dt className="text-muted-foreground">举报对象</dt><dd>{display(evidence.target_type, "target_type")} · {str(evidence.target_id)}</dd>
      <dt className="text-muted-foreground">被举报账号</dt><dd>{str(evidence.target_account_id) || "未提供"}</dd></dl>
    {evidence.target_evidence != null && <div className="mt-3"><DataView data={evidence.target_evidence} /></div>}
  </section>;
  return null;
}
