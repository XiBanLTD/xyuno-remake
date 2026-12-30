import { str, type Row } from "../../infra/api";
import { field, type FormSpec } from "../../shared/forms/model";
export const purposeNames: Record<string, string> = { role: "角色模板", memory_short: "短期记忆模板", memory_long: "长期记忆模板", lingxin_lite: "灵芯精简模板", agent: "Agent 状态栏模板", support: "客服小助手模板" };
const path = "product/prompt-bindings";
const entries = (): [string, string][] => Object.entries(purposeNames);
/** The scope of a row: '' is every tenant. A binding is edited at the revision on screen; 0 when the purpose is not bound yet. */
export const scopeLabel = (row: Row) => (str(row.tenant_id) ? "租户 " + str(row.tenant_id) : "全部租户");
/**
 * Bind a purpose to the text of a published prompt version. The operator renders the version (template mode) on the scheme page and
 * pastes the text here with the scheme number and version; the server stores the text's own checksum.
 */
export function bindingForm(purpose?: string, current?: Row, tenants?: string[]): FormSpec {
  const root = tenants !== undefined;
  return {
    title: current ? "更换绑定" : "绑定提示词版本",
    description: "只绑定已发布版本的模板文本，保存后新排队的任务使用它，已排队的任务保持原来的文本。客服模板最多 2000 字。",
    method: "POST", path, statusPath: path, conflictRequiresRefresh: true, submitLabel: "保存绑定",
    fields: [
      field("purpose", "用途", "select", entries(), true),
      ...(root ? [field("tenant_id", "租户（留空为全部租户）", "text")] : []),
      field("prompt_id", "方案编号", "text", undefined, true),
      field("version", "版本号", "text", undefined, true),
      field("content", "模板文本", "textarea", undefined, true),
    ],
    initial: { purpose: purpose ?? "support", tenant_id: str(current?.tenant_id), prompt_id: str(current?.prompt_id), version: str(current?.version), content: "" },
    body: v => {
      const version = Number(v.version);
      if (!v.prompt_id.trim() || !Number.isInteger(version) || version < 1) throw new Error("请填写方案编号与版本号。");
      if (!v.content.trim()) throw new Error("请粘贴模板文本。");
      return { action: "bind", purpose: v.purpose, revision: Number(current?.revision ?? 0), ...(root ? { tenant_id: v.tenant_id.trim() } : {}),
        prompt_id: v.prompt_id.trim(), version, content: v.content };
    },
  };
}
export function unbindForm(row: Row): FormSpec {
  return {
    title: "解绑", description: `解绑后「${purposeNames[str(row.purpose)] ?? str(row.purpose)}」（${scopeLabel(row)}）恢复使用内置模板，已排队的任务保持原来的文本。`,
    method: "POST", path, statusPath: path, fields: [], initial: {}, destructive: true, confirm: true, conflictRequiresRefresh: true,
    body: () => ({ action: "unbind", purpose: str(row.purpose), revision: Number(row.revision), ...(str(row.tenant_id) ? { tenant_id: str(row.tenant_id) } : {}) }),
  };
}
