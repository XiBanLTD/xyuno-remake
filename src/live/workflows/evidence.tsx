import { useState } from "react";
import { WorkPreview } from "../preview";
import { DataView, display } from "../components";
import { object, str, type Row, type Value } from "../api";

function Material({ id, asset }: { id: string; asset: Row }) {
  const [failed, setFailed] = useState(false);
  const url = str(asset.url);
  if (failed || !url) return <span className="rounded border px-3 py-2 text-xs text-muted-foreground">{id} · {failed ? "加载失败" : "图片暂不可用"}</span>;
  return <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" aria-label={'查看原图 ' + id}>
    <img className="h-24 w-24 rounded-md border object-contain" loading="lazy" referrerPolicy="no-referrer" src={url} alt={id} onError={() => setFailed(true)} />
  </a>;
}
function Gallery({ images, assets }: { images: Value | undefined; assets: Row }) {
  const ids = Array.isArray(images) ? images.map(v => typeof v === "string" ? v : str(object(v).id)).filter(Boolean) : [];
  return ids.length ? <div className="flex flex-wrap items-start gap-2">{ids.map((id, i) => <Material key={i + ":" + id + ":" + str(object(assets[id]).url)} id={id} asset={object(assets[id])} />)}</div> : <span className="text-muted-foreground">未提供</span>;
}
export function Evidence({ order }: { order: Row }) {
  const evidence = object(order.evidence), assets = object(order.review_assets);
  return <section className="grid min-w-0 gap-4">
    {(["input", "generated"] as const).map(type => <section className="rounded-lg border p-4" key={type}>
      <h3 className="mb-3 font-semibold">{type === "input" ? "用户输入" : "生成结果"}</h3>
      <dl className="grid gap-2 text-sm"><dt className="text-muted-foreground">文字</dt><dd className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words">{str(evidence[type + "_text"]) || "未提供"}</dd>
        <dt className="text-muted-foreground">图片</dt><dd><Gallery images={evidence[type + "_images"]} assets={assets} /></dd></dl>
    </section>)}
    {order.source === "publication" && <section className="rounded-lg border p-4"><h3 className="mb-3 font-semibold">送审作品快照</h3>
      <WorkPreview row={{ ...evidence, id: order.case_id, review_assets: assets }} module="reviews" /><Gallery images={Object.keys(assets)} assets={assets} /></section>}
    {order.domain === "report" && <section className="rounded-lg border p-4"><h3 className="mb-3 font-semibold">举报证据</h3>
      <dl className="grid gap-2 text-sm"><dt className="text-muted-foreground">举报原因</dt><dd className="whitespace-pre-wrap">{str(evidence.reason) || "未提供"}</dd>
        <dt className="text-muted-foreground">举报对象</dt><dd>{display(evidence.target_type, "target_type")} · {str(evidence.target_id)}</dd>
        <dt className="text-muted-foreground">被举报账号</dt><dd>{str(evidence.target_account_id) || "未提供"}</dd></dl>
      {evidence.target_evidence != null && <div className="mt-3"><DataView data={evidence.target_evidence} /></div>}</section>}
  </section>;
}
