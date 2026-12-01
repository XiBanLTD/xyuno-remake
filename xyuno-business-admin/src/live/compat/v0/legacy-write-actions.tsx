import { useState } from "react";
import { Button } from "@/components/ui/button";
import { xiaohongshuError, normalizeXiaohongshu } from "@xinyuzhou/contracts/beta-account";
import { str, type Row } from "../../infra/api";
import { ActionDialog } from "../../shared/action-dialog";
import type { FormSpec } from "../../shared/operations/forms";
import { legacyCanAccess } from "./legacy-product";

export type LegacyWriteAction = "backfill" | "suspend" | "activate" | "review";
/** Old account editing is one-time backfill; it has no profile or revision update contract. */
export function legacyWriteSpec(action: LegacyWriteAction, row: Row): FormSpec {
  const id = str(row.id);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw Error("记录标识无效。");
  const path = `product/${action === "review" ? "reviews" : "accounts"}/${id}`;
  const base: FormSpec = { conflictRequiresRefresh: true, title: "", method: "PATCH", path, statusPath: path, fields: [], initial: {}, body: () => ({}) };
  if (action === "backfill") return {
    ...base, title: "补录小红书号", requireChange: true,
    description: "小红书号只能补录一次，已填写后不可修改。旧版不支持在此编辑昵称、手机号或其他资料。",
    initial: { xiaohongshu_id: "" },
    fields: [{ key: "xiaohongshu_id", label: "小红书号", required: true, maxLength: 15 }],
    body: value => ({ xiaohongshu_id: normalizeXiaohongshu(value.xiaohongshu_id) }),
    validate: body => { const error = xiaohongshuError(body.xiaohongshu_id); if (error) throw Error(error); },
  };
  if (action === "review") return {
    ...base, title: "审核作品", method: "POST", path: path + "/decision", confirm: true,
    description: "对当前待审版本直接作出决定。通过后按所选分级发布，驳回保留审核说明。",
    initial: { status: "approved", reason: "", age_rating: "unrated" },
    fields: [
      { key: "status", label: "审核决定", type: "select", options: [["approved", "通过"], ["rejected", "驳回"]] },
      { key: "age_rating", label: "内容分级", type: "select", options: [["general", "全年龄"], ["adult", "成年人"], ["unrated", "未分级"]] },
      { key: "reason", label: "审核说明", type: "textarea", maxLength: 2000 },
    ],
    body: value => ({ status: value.status, reason: value.reason.trim(), age_rating: value.age_rating }),
  };
  const suspend = action === "suspend";
  return {
    ...base, title: suspend ? "停用账号" : "启用账号", confirm: true,
    description: suspend ? "停用后用户将无法继续使用，现有会话和运行任务按旧服务规则处理。" : "启用后用户需要重新登录。",
    initial: { reason: "" },
    fields: suspend ? [{ key: "reason", label: "停用原因", type: "textarea", required: true, maxLength: 2000 }] : [],
    body: value => ({ status: suspend ? "suspended" : "active", expected_status: str(row.product_status), reason: suspend ? value.reason.trim() : "" }),
    validate: body => { if (suspend && !body.reason) throw Error("请填写停用原因。"); },
  };
}
export function LegacyWriteActions({ module, row, profile, onSaved }: { module: string; row: Row; profile: Row; onSaved: () => void }) {
  const [action, setAction] = useState<LegacyWriteAction>();
  if (!legacyCanAccess(profile, module)) return null;
  const editableAccount = module === "accounts" && ["active", "suspended"].includes(str(row.product_status));
  const pendingReview = module === "reviews" && row.status === "pending";
  return <div className="mt-4 flex flex-wrap gap-2">
    {editableAccount && !row.xiaohongshu_id && <Button variant="outline" onClick={() => setAction("backfill")}>补录小红书号</Button>}
    {editableAccount && <Button variant="outline" onClick={() => setAction(row.product_status === "active" ? "suspend" : "activate")}>{row.product_status === "active" ? "停用账号" : "启用账号"}</Button>}
    {pendingReview && <Button onClick={() => setAction("review")}>审核作品</Button>}
    {module === "accounts" && !editableAccount && <p className="text-sm text-muted-foreground">已注销账号不可修改或重新启用。</p>}
    {action && <ActionDialog spec={legacyWriteSpec(action, row)} onClose={() => setAction(undefined)} onSaved={onSaved} />}
  </div>;
}
