import { SelectControl } from '@xinyuzhou/admin-ui'
import { credits } from "../billing/billing-display";
import { useRef, useState } from "react";
import { WorkflowDialog } from "./dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { adminRequest, object, str, type Row } from "../../infra/api";
import { getActiveTarget, getTargetEpoch } from "../../infra/target";
import { useAdmin } from "../../auth/session";
import { ReviewerPicker } from "./reviewers";
import { actionNames, conclusionNames, selectClass, strings, useCommand, WriteFeedback } from "./shared";

import { audioIds, reviewAudioAsset } from "./review-audio";
import { orderChecks } from "./checklist";

export type Operation = "claim" | "assign" | "decide" | "reconcile";
const operationNames: Record<Operation, string> = { claim: "领取工单", assign: "转派工单", decide: "提交审核决定", reconcile: "核实执行结果" };
export function OrderAction({ order, operation, initialConclusion = "", close, saved }: { order: Row; operation: Operation; initialConclusion?: string; close: () => void; saved: () => void }) {
  const config = object(order.config), isReport = order.domain === "report", isPayment = order.domain === "payment_review", isNotice = order.domain === "notice_grant", isSettlement = order.domain === "creator_settlement", evidence = object(order.evidence);
  const targetType = str(evidence.target_type);
  const choices = strings(config.actions).filter(value => {
    if (value.includes("suspend") && !order.can_suspend) return false;
    if (value === "hide" || value === "hide_suspend") return ["publication", "post", "comment"].includes(targetType);
    if (value === "reject_review") return targetType === "publication" && !!evidence.target_review_id;
    return true;
  });
  const checks = orderChecks(order), issues = checks.filter(check => check.issue);
  const incomplete = checks.some(check => check.required && !check.confirmation && !check.issue);
  const positiveBlocked = incomplete || issues.length > 0;
  const summary = issues.map(check => check.title + "：" + str(check.issue?.reason)).join("\n");
  const audio = audioIds(evidence.generated_audio);
  const assets = object(order.review_assets);
  const hasUnavailableAudio = () => audio.some(id => (reviewAudioAsset(assets, id)?.expires ?? 0) <= Date.now());
  const [audioExpired, setAudioExpired] = useState(false);
  const audioUnavailable = audioExpired || hasUnavailableAudio();
  const hasOutput = !!str(evidence.generated_text).trim() || (Array.isArray(evidence.generated_images) && evidence.generated_images.length > 0) || audio.length > 0;
  const releaseBlocked = order.source === "generation" && (!hasOutput || audioUnavailable);
  const [conclusion, setConclusion] = useState(initialConclusion), [editedReason, setReason] = useState<string>(), [assignee, setAssignee] = useState(""),
    [action, setAction] = useState(""), [rating, setRating] = useState("unrated");
  const defaultReason = operation === "decide" && ["rejected", "dismissed"].includes(conclusion) ? summary : "";
  const reason = editedReason ?? defaultReason;
  const reportAction = isReport && conclusion === "upheld" ? (choices.length === 1 ? choices[0] : action) : "";
  const publish = order.source === "publication" && conclusion === "approved";
  const base = { revision: order.revision };
  const body: Row = operation === "decide" ? { ...base, conclusion, reason: reason.trim(), ...(reportAction ? { action: reportAction } : {}), ...(publish ? { age_rating: rating } : {}) }
    : operation === "assign" ? { ...base, assignee, reason: reason.trim() } : base;
  const dirty = operation === "decide" ? Boolean(conclusion !== initialConclusion || reason.trim() !== defaultReason.trim() || rating !== "unrated" || action) : operation === "assign" && !!(assignee || reason.trim());
  const support = order.source === "support";
  const requireReason = operation === "assign" || (operation === "decide" && (conclusion === "rejected" || isReport || support || isPayment));
  const allowed = operation === "decide" ? !!conclusion && reason.trim().length <= 2000 && !(positiveBlocked && ["approved", "upheld"].includes(conclusion)) && !(conclusion === "approved" && releaseBlocked) && (!isReport || conclusion !== "upheld" || !!reportAction)
    : operation === "assign" ? !!assignee && assignee !== order.assignee : true;
  const { token } = useAdmin();
  const origin = useRef({ target: getActiveTarget(), epoch: getTargetEpoch() }).current;
  const [awaiting, setAwaiting] = useState<Row>(), [checking, setChecking] = useState(false), [checkError, setCheckError] = useState("");
  const path = "product/work-orders/" + encodeURIComponent(str(order.id));
  const command = useCommand(result => {
    if (["unknown", "executing"].includes(str(result.state))) setAwaiting(result);
    else saved();
  }, str(order.source));
  const locked = checking || command.locked || !!awaiting;
  async function checkResult() {
    if (checking || command.locked) return;
    if (command.lookup) { command.lookup(); return; }
    if (origin.epoch !== getTargetEpoch() || origin.target.id !== getActiveTarget().id) {
      setCheckError("当前管理目标已切换，请重新打开原工单后核实。"); return;
    }
    setChecking(true); setCheckError("");
    try {
      const current = await adminRequest(token, path, "GET", undefined, undefined, origin.target);
      if (["executing", "unknown"].includes(str(current.state))) {
        setAwaiting(current);
        command.submit(path + "/reconcile", { revision: current.revision });
      } else saved();
    } catch (error) { setCheckError((error as Error).message); }
    finally { setChecking(false); }
  }
  const target = reportAction.includes("suspend") ? str(evidence.target_account_id) : "";
  const title = operationNames[operation];
  return <WorkflowDialog title={title} busy={locked} dirty={dirty} onClose={close}
    footer={awaiting ? <Button disabled={checking || command.locked} onClick={checkResult}>核实执行结果</Button> :
      <Button form="order-action" type="submit" disabled={locked || !allowed || (requireReason && !reason.trim())}>{title}</Button>}>
    <form id="order-action" onSubmit={e => {
      e.preventDefault();
      if (operation === "decide" && order.source === "generation" && conclusion === "approved" && hasUnavailableAudio()) {
        setAudioExpired(true);
        return;
      }
      if (!locked && allowed && (!requireReason || reason.trim())) command.submit(path + "/" + operation, body);
    }}>
      <fieldset disabled={locked} className="grid gap-3 text-sm"><p className="break-all text-muted-foreground">工单 {str(order.id)} · 轮次 {str(order.attempt_id)}</p>
        {operation === "claim" && <p>领取后此工单将分配给你。</p>}
        {operation === "reconcile" && <p>{order.actor_id === order.assignee ? "查询原决定的回执，未执行时可按原请求继续执行。" : "仅查询原审核决定的回执。需要重新执行时，由原审核人操作。"}</p>}
        {operation === "assign" && <section className="grid gap-1"><h3>新审核人员</h3><ReviewerPicker single actor={str(order.actor_id)} tenant={str(order.tenant_id)}
          selected={assignee ? [assignee] : []} set={ids => setAssignee(ids[0] || "")} /></section>}
        {operation === "decide" && <><label className="admin-form-field"><span className="font-medium">审核结论</span><span className="admin-form-control grid gap-1.5"><SelectControl className={selectClass} required value={conclusion} onValueChange={e => setConclusion(e)}>
          <option value="">选择审核结论</option>{(isPayment ? ["verified_paid", "verified_unpaid", "refund_handled", "no_action"] : isReport ? ["upheld", "dismissed"] : ["approved", "rejected"]).map(k => <option key={k} value={k} disabled={(positiveBlocked && ["approved", "upheld"].includes(k)) || (k === "approved" && releaseBlocked)}>{conclusionNames[k]}</option>)}</SelectControl></span></label>
          {issues.length > 0 && <section className="rounded-md border border-destructive/40 p-3"><h3 className="font-semibold">未解决问题（{issues.length}）</h3><ul className="mt-1 list-disc ps-5">{issues.map(check => <li key={check.id} className="whitespace-pre-wrap break-words">{check.title}：{str(check.issue?.reason)}</li>)}</ul></section>}
          {incomplete && <p role="status">请先确认全部必填检查项，才能提交{isReport ? "举报成立" : "审核通过"}。</p>}
          {order.source === "generation" && !hasOutput && <p>本轮没有可发放的生成结果。</p>}
          {order.source === "generation" && audioUnavailable && <p role="status">生成音频暂不可用，请重新打开工单核对后再批准发放。</p>}
          {isReport && conclusion === "upheld" && <label className="admin-form-field"><span className="font-medium">处置方案</span><span className="admin-form-control grid gap-1.5"><SelectControl className={selectClass} required value={reportAction} onValueChange={e => setAction(e)}>
            <option value="">选择处置方案</option>{choices.map(k => <option key={k} value={k}>{actionNames[k]}</option>)}</SelectControl>{!choices.length && <span role="status">没有可执行的处置方案。</span>}</span></label>}
          {publish && <label className="admin-form-field"><span className="font-medium">年龄分级</span><span className="admin-form-control grid gap-1.5"><SelectControl className={selectClass} value={rating} onValueChange={e => setRating(e)}>
            <option value="unrated">未分级</option><option value="general">全年龄</option><option value="adult">成人</option></SelectControl></span></label>}</>}
        {(operation === "decide" || operation === "assign") && <><label className="admin-form-field"><span className="font-medium">{operation === "assign" ? "转派原因" : support ? "处理意见" : isPayment ? "结论说明" : "审核原因"}{requireReason && "（必填）"}</span><span className="admin-form-control grid gap-1.5"><Textarea required={requireReason} value={reason} onChange={e => setReason(e.target.value)} /></span></label>
          {reason.trim().length > 2000 && <p role="alert">请将原因精简至 2000 字以内。</p>}
          {operation === "decide" && <div className="flex flex-wrap gap-2">{strings(config.reasons).map(r => <Button type="button" size="sm" variant="outline" key={r} onClick={() => setReason(r)}>{r}</Button>)}</div>}</>}
        {operation === "decide" && conclusion && <section className="rounded-md bg-muted p-3"><strong>执行预览</strong>
          {support && <p>处理意见将发送给用户，并更新原客服工单状态。</p>}
          {isPayment && <p>仅记录人工结论与说明，不退款、不扣回，也不改变订单与账务。</p>}
          {isNotice && conclusion === "approved" && <p>批准后向租户 {str(order.tenant_id)} 的 {str(object(evidence.evidence).expected)} 个正常账号发送通知，收件人在截止前可领取奖励；人数变化时批准会被拒绝，需要驳回后重新申请。</p>}
          {isNotice && conclusion === "rejected" && <p>驳回后不发送通知，收件人不会收到任何消息。</p>}
          {isSettlement && conclusion === "approved" && <p>批准后立即执行：整日重算{str(evidence.kind) === "reverse" ? "并按冲正额调整该作品当日分成" : ""}，只把差额写入作者的电池包，不退款、不扣回读者电量。申请已过期（该日记录已被其他操作改动）时批准会被拒绝，需要驳回后重新申请。</p>}
          {isSettlement && conclusion === "rejected" && <p>驳回后不执行，任何作者的账目都不变。</p>}
          {!support && !isPayment && !isNotice && !isSettlement && conclusion === "approved" && <p>{order.source === "credit_grant" ? "向账号 " + str(order.account_id) + " 发放 " + credits(evidence.amount_microcredits) + " 沙箱积分" : publish ? "发布作品 " + str(evidence.work_id || order.case_id) : order.source === "creator" ? "授予账号 " + str(order.account_id) + " 创作者资格" : "向用户 " + str(order.account_id) + " 发放本轮生成结果"}。</p>}
          {!support && !isPayment && !isNotice && !isSettlement && conclusion === "rejected" && <p>{order.source === "credit_grant" ? "驳回积分申请，本次不入账" : order.source === "creator" ? "驳回本轮创作者申请" : "驳回本轮内容"}，并记录原因。</p>}{conclusion === "dismissed" && <p>记录举报不成立并结束处理。</p>}
          {reportAction && <p>{actionNames[reportAction]}{reportAction !== "none" && reportAction !== "suspend" && " · 对象 " + str(evidence.target_id)}{target && " · 账号 " + target}</p>}</section>}
      </fieldset>
    </form>{awaiting && <p role="status" className="text-sm">审核决定已保存，执行结果待核实。{str(awaiting.error)}</p>}
    {checkError && <p role="alert" className="text-sm">{checkError}</p>}<WriteFeedback command={command} />
  </WorkflowDialog>;
}
