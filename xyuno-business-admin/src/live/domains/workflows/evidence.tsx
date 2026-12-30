import { getActiveTarget } from "../../infra/target";
import { ReportTarget } from "./report-target";
import { credits } from "../billing/billing-display";
import { audioIds, reviewAudioAsset } from "./review-audio";
import { useState } from "react";
import { WorkPreview } from "../content/preview";
import { DataView } from "../../shared/data-view";
import { display } from "../../shared/display";
import { TicketMessages } from "../support/ticket-messages";
import { pointsText } from "../commerce/creator-revenue-forms";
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

function ReviewAudio({ label, asset }: { label: string; asset: ReturnType<typeof reviewAudioAsset> }) {
  const [status, setStatus] = useState<"expired" | "failed">();
  if (!asset || status || asset.expires <= Date.now()) {
    const message = !asset ? "音频暂不可用" : status === "failed" ? "音频加载失败，请重新打开工单" : "音频链接已过期，请重新打开工单";
    return <p className="text-sm text-muted-foreground" role="status">{label} · {message}</p>;
  }
  return <div className="grid gap-1">
    <p className="text-sm font-medium">{label}</p>
    <audio className="max-w-full" aria-label={label} tabIndex={0} controls preload="none" src={asset.url}
      onError={() => setStatus(asset.expires <= Date.now() ? "expired" : "failed")}
      onPlay={event => {
        if (asset.expires <= Date.now()) {
          event.currentTarget.pause();
          setStatus("expired");
        }
      }} />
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
      const audio = type === "generated" ? audioIds(evidence.generated_audio) : [];
      return <section key={type} className="grid min-w-0 gap-3 rounded-lg border p-4">
        <h2 className="font-semibold">{type === "input" ? "用户输入" : "生成结果"}</h2>
        {text.trim() && <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-sm">{text}</p>}
        {ids.length > 0 && <Gallery ids={ids} assets={assets} />}
        {audio.map((id, index) => {
          const asset = reviewAudioAsset(assets, id);
          return <ReviewAudio key={JSON.stringify([id, asset?.url, asset?.expires])} label={"生成音频 " + (index + 1)} asset={asset} />;
        })}
        {!text.trim() && ids.length === 0 && audio.length === 0 && <p className="text-sm text-muted-foreground">
          {type === "input" ? "本轮未提供用户输入。" : "本轮未提供可发放的生成结果。"}
        </p>}
      </section>;
    })}
  </div>;
  if (order.source === "payment_review") return <PaymentReviewEvidence order={order} />;
  if (order.source === "notice_grant") return <NoticeGrantEvidence order={order} />;
  if (order.source === "creator_settlement") return <CreatorSettlementEvidence order={order} />;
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
  if (order.domain === "report" && getActiveTarget().version === "v1") return <ReportTarget key={str(order.id) + ":" + str(order.revision)} order={order} />;
  if (order.domain === "report") return <section className="rounded-lg border p-4">
    <h2 className="mb-3 font-semibold">举报证据</h2>
    <dl className="grid gap-2 text-sm"><dt className="text-muted-foreground">举报原因</dt><dd className="whitespace-pre-wrap break-words">{str(evidence.reason) || "未提供"}</dd>
      <dt className="text-muted-foreground">举报对象</dt><dd>{display(evidence.target_type, "target_type")} · {str(evidence.target_id)}</dd>
      <dt className="text-muted-foreground">被举报账号</dt><dd>{str(evidence.target_account_id) || "未提供"}</dd></dl>
    {evidence.target_evidence != null && <div className="mt-3"><DataView data={evidence.target_evidence} /></div>}
  </section>;
  return null;
}

const reviewKinds: Record<string, string> = { discrepancy: "差异", refund_signal: "退款信号", trade_contested: "交易号争抢", apple_sandbox_unlisted: "Apple Sandbox 非名单订单" };
const channels: Record<string, string> = { wechat: "微信支付", alipay: "支付宝", apple: "App Store" };
const reasons: Record<string, string> = {
  identity_or_amount: "渠道返回的商户、应用或金额与原订单不一致", payer_amount: "实付金额异常", refund: "收到退款信号", refund_mismatch: "退款通知与原订单不符",
  closed_after_payment: "付款后交易被关闭，无法排除全额退款", closed_unconfirmed: "渠道显示交易已关闭，但不是本系统发起的关闭", closed_after_receipt: "已收款的订单被渠道关闭",
  receipt_mismatch: "同一交易号被另一张订单认领", duplicate_reference: "该交易号已属于另一张订单", notification_reused: "通知号被另一张订单复用", notification_mismatch: "通知内容与本商户不符",
  snapshot_mismatch: "订单快照与冻结的摘要不符", delivery_mismatch: "发货前复核不通过", payment_after_close: "订单已关闭后又收到付款", payment_without_issue: "订单尚未出码却收到付款",
  unexpected_payment: "待付状态下出现付款迹象", unrecognised_status: "渠道返回了无法识别的交易状态", payer_error: "渠道报告付款失败", close_mismatch: "关单应答与原交易不一致", sandbox_not_listed: "Sandbox 订单的账号不在审核名单",
};
const money = (fen: unknown) => typeof fen === "number" ? (fen / 100).toFixed(2) + " 元" : "—";
/** The facts the Client froze when it stopped the order. Read-only: the work order records a conclusion and nothing else. */
function PaymentReviewEvidence({ order }: { order: Row }) {
  const facts = object(object(order.evidence).evidence), kind = str(object(order.evidence).kind), peer = str(object(order.evidence).peer_order_id);
  const reason = str(facts.reason);
  return <section className="rounded-lg border p-4" aria-label="待核事实">
    <h2 className="mb-1 font-semibold">待核事实</h2>
    <p className="mb-3 text-xs text-muted-foreground">以下为系统停发订单时冻结的证据，只读。结论只作记录：不会退款、扣回或修改订单。</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-words">
      <dt>类型</dt><dd>{reviewKinds[kind] ?? "未知类型"}{!reviewKinds[kind] && <span className="ms-2 text-xs text-muted-foreground">{kind}</span>}</dd>
      <dt>原因</dt><dd>{reasons[reason] ?? (reason || "—")}{reasons[reason] === undefined && reason && <span className="ms-2 text-xs text-muted-foreground">{reason}</span>}</dd>
      <dt>支付渠道</dt><dd>{channels[str(facts.channel)] ?? (str(facts.channel) || "—")}</dd>
      <dt>订单号</dt><dd>{str(object(order.evidence).order_id) || "—"}</dd>
      {peer && <><dt>关联订单</dt><dd>{peer}</dd></>}
      <dt>商户单号</dt><dd>{str(facts.out_trade_no) || "—"}</dd>
      <dt>渠道交易号</dt><dd>{str(facts.transaction_id) || "—"}</dd>
      <dt>订单金额</dt><dd>{money(facts.expected_total)}</dd>
      <dt>渠道回报金额</dt><dd>{money(facts.observed_total)}</dd>
      <dt>实付金额</dt><dd>{money(facts.payer_total)}</dd>
      <dt>渠道交易状态</dt><dd>{str(facts.trade_state) || str(facts.trade_status) || "—"}</dd>
      <dt>订单状态</dt><dd>{str(facts.order_status) || "—"}{facts.delivered === true && "（已发货，原账保留）"}</dd>
      <dt>发现时间</dt><dd>{display(facts.observed_at, "created_at")}</dd>
    </dl></section>;
}

const noticeRewards: Record<string, string> = { general: "永久通用电量", timed_general: "限时通用电量", membership: "会员", none: "无奖励" };
/** What the operator asked to send. Read-only: approving sends exactly this; rejecting sends nothing. */
function NoticeGrantEvidence({ order }: { order: Row }) {
  const batch = object(order.evidence), plan = object(object(batch.evidence).plan), facts = object(batch.evidence), reward = str(batch.reward);
  return <section className="rounded-lg border p-4" aria-label="通知批次">
    <h2 className="mb-1 font-semibold">待发送的通知</h2>
    <p className="mb-3 text-xs text-muted-foreground">批准后才会向收件人写入通知，奖励随通知一起领取；驳回则不发送。以下内容只读。</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-words">
      <dt>标题</dt><dd>{str(batch.title)}</dd>
      <dt>正文</dt><dd className="whitespace-pre-wrap">{str(batch.text)}</dd>
      <dt>奖励</dt><dd>{noticeRewards[reward] ?? (reward || "—")}{reward === "membership" ? ` · ${str(plan.name)} ${str(plan.days)} 天` : reward === "none" ? "" : ` × ${str(facts.points)}`}</dd>
      <dt>领取截止</dt><dd>{facts.deadline ? display(facts.deadline, "created_at") : "不限"}</dd>
      <dt>受众</dt><dd>{facts.audience === "all" ? "该租户全部正常账号" : `指定 ${Array.isArray(facts.ids) ? facts.ids.length : 0} 个账号`}（确认人数 {str(facts.expected)}）</dd>
      <dt>申请人</dt><dd>{str(order.account_id) || "—"}</dd>
    </dl></section>;
}

/** What the operator asked for. Read-only: approving carries out exactly this; rejecting changes nothing. Amounts are points, never readers. */
function CreatorSettlementEvidence({ order }: { order: Row }) {
  const request = object(order.evidence), facts = object(request.evidence), reverse = request.kind === "reverse";
  return <section className="rounded-lg border p-4" aria-label="结算申请">
    <h2 className="mb-1 font-semibold">{reverse ? "冲正申请" : "补结申请"}</h2>
    <p className="mb-3 text-xs text-muted-foreground">批准后按日整日重算，只把差额写入作者的电池包；驳回则不执行。以下内容只读，不包含读者信息。</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:break-words">
      <dt>结算日（北京时间）</dt><dd>{str(request.day) || "—"}</dd>
      {reverse && <><dt>作者</dt><dd>{str(facts.author_name) || "—"}（{str(request.author_id)}）</dd>
        <dt>作品</dt><dd>{str(facts.title) || "—"}（{str(request.publication_id)}）</dd>
        <dt>当日核销电量</dt><dd>{pointsText(facts.micros)} 点</dd>
        <dt>冲正额</dt><dd>{pointsText(facts.previous)} 点 → {pointsText(facts.target)} 点</dd></>}
      <dt>原因</dt><dd className="whitespace-pre-wrap">{str(facts.reason) || "—"}</dd>
      <dt>申请人</dt><dd>{str(order.account_id) || "—"}</dd>
    </dl></section>;
}
