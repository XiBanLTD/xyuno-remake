import { decimal, decimalUnits, object, str, type Row } from "../../infra/api";
import { createFormSpec, field, type Field, type FormSpec } from "../../shared/forms/model";
import { defaultInviteText, inviteRuleName } from "./invite-content";

export function inviteForm(module: string, action: string, row: Row = {}): FormSpec {
  const base = "product/" + module;
  const spec = createFormSpec(module, action, row);
  if (module === "invite-policy") {
    const tenant = str(row.tenant_id);
    const creating = action === "新建";
    spec.path = creating ? base + "/records" : base;
    spec.title = creating ? "创建邀请规则" : `编辑邀请规则 · ${tenant ? inviteRuleName(tenant) : "当前管理范围"}`;
    spec.fields = [
      ...(creating ? [{ ...field("tenant_id", row.managed_tenant ? "适用租户" : "租户 ID（全局规则填 *）", "text", undefined, true), maxLength: 120, disabled: !!row.managed_tenant }] : []),
      field("enabled", "启用邀请规则", "checkbox"),
      field("bind", "绑定邀请人奖励（积分）", "text", undefined, true),
      field("conversation", "首次对话奖励（积分）", "text", undefined, true),
    ];
    spec.initial = {
      ...(creating ? { tenant_id: str(row.managed_tenant || row.tenant_id) } : {}),
      bind: decimal(row.bind_reward),
      conversation: decimal(row.conversation_reward),
      enabled: String(row.enabled ?? false),
    };
    spec.body = (v) => ({
      ...(creating ? { tenant_id: v.tenant_id.trim() } : tenant ? { tenant_id: tenant } : {}),
      bind_reward: decimalUnits(v.bind),
      conversation_reward: decimalUnits(v.conversation),
      enabled: v.enabled === "true",
    });
  } else if (module === "registration-invites") {
    const messageField: Field = {
      ...field("share_text", "邀请文案（支持 emoji，复制时会附上邀请码）", "textarea", undefined, true),
      maxLength: 500,
    };
    if (action === "批量生成" || action === "添加邀请码") {
      const batch = action === "批量生成";
      const policies = Array.isArray(row.policies) ? row.policies.map(object) : [];
      const policyOptions: [string, string][] = policies.map(policy => {
        const id = str(policy.tenant_id);
        return [id, inviteRuleName(id)];
      });
      spec.path = base;
      spec.fields = [
        ...(batch ? [field("count", "数量（1–100）", "number", undefined, true)] : []),
        field("policy_tenant_id", "邀请规则", "select", [["", "请选择邀请规则"], ...policyOptions], true),
        messageField,
      ];
      spec.initial = { count: batch ? "10" : "1", policy_tenant_id: "", share_text: defaultInviteText };
      spec.body = v => ({ count: batch ? Number(v.count) : 1, policy_tenant_id: v.policy_tenant_id, share_text: v.share_text.trim() });
      spec.validate = body => {
        if (typeof body.count !== "number" || !Number.isInteger(body.count) || body.count < 1 || body.count > 100)
          throw Error("请输入 1–100 的整数。");
        if (!body.policy_tenant_id) throw Error("请选择邀请规则。");
        if (!body.share_text) throw Error("请填写邀请文案。");
      };
    } else if (action === "编辑内容") {
      spec.method = "PATCH";
      spec.fields = [messageField, { ...field("code", "邀请码"), disabled: true }];
      spec.initial = { code: str(row.code), share_text: str(row.share_text ?? defaultInviteText) };
      spec.body = v => ({ revision: row.revision, share_text: v.share_text.trim() });
      spec.validate = body => {
        if (!body.share_text) throw Error("请填写邀请文案。");
      };
    } else {
      spec.method = action === "删除邀请码" ? "DELETE" : "PATCH";
      spec.confirm = true;
      spec.body = () => ({
        revision: row.revision,
        ...(spec.method === "PATCH"
          ? { state: row.state === "paused" ? "active" : "paused" }
          : {}),
      });
    }
  }
  return spec;
}
