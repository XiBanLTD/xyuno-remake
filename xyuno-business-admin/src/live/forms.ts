import { decimal, decimalUnits, object, str, type Row } from "./api";
import { defaultInviteText, inviteRuleName } from "./invite-content";
export type Field = {
  key: string;
  label: string;
  type?:
    | "text"
    | "tel"
    | "email"
    | "password"
    | "textarea"
    | "number"
    | "datetime-local"
    | "avatar"
    | "checkbox"
    | "select";
  options?: [string, string][];
  optionsFor?: (values: Record<string, string>) => [string, string][];
  selectValues?: (choice: string, values: Record<string, string>) => Record<string, string>;
  required?: boolean;
  disabled?: boolean;
  maxLength?: number;
  placeholder?: string;
};
export type FormSpec = {
  title: string;
  path: string;
  method: string;
  statusPath: string;
  fields: Field[];
  initial: Record<string, string>;
  body: (v: Record<string, string>) => Row;
  validate?: (body: Row) => void;
  confirm?: boolean;
  requireChange?: boolean;
  description?: string;
  destructive?: boolean;
  conflictRequiresRefresh?: boolean;
};
// These writes store their result in the product-admin or invitation replay table.
export function supportsReplay(method: string, path: string) {
  const resource = path.replace(/^product\//, "");
  if (resource === path) return false;
  switch (method) {
    case "POST":
      if (resource === "taxonomy") return true;
      if (/^announcements(?:\/[^/]+\/(?:publish|offline))?$/.test(resource)) return true;
      return /^(catalog|activities|cdk|prices|invite-policy(?:\/records)?|registration-invites|dashboard\/push-weights|accounts\/(?:create|batch-suspend))$/.test(resource)
        || /^(reviews|creators|withdrawals|participations)\/[^/]+\/decision$/.test(resource)
        || /^(publications\/[^/]+\/takedown|reports\/[^/]+\/resolve|earnings\/[^/]+\/settle)$/.test(resource);
    case "PATCH":
      if (/^taxonomy\/[^/]+$/.test(resource)) return true;
      if (/^announcements\/[^/]+$/.test(resource)) return true;
      return /^(accounts|activities|catalog)\/[^/]+$/.test(resource)
        || /^registration-invites\/[1-9]\d{0,17}$/.test(resource);
    case "DELETE":
      if (/^announcements\/[^/]+$/.test(resource)) return true;
      return /^registration-invites\/[1-9]\d{0,17}$/.test(resource) || /^accounts\/[^/]+$/.test(resource);
    default:
      return false;
  }
}
const field = (
  key: string,
  label: string,
  type: Field["type"] = "text",
  options?: [string, string][],
  required = false,
): Field => ({ key, label, type, options, required });
const customerProfileFields = [
  { ...field("phone", "手机号", "tel"), maxLength: 16 },
  { ...field("display_bio", "个人简介", "textarea"), maxLength: 2000 },
  field("display_avatar", "头像", "avatar"),
  { ...field("xiaohongshu", "小红书号"), maxLength: 15 },
  field("is_beta", "内测资格", "checkbox"),
];
function validateCustomerContacts(body: Row) {
  if (typeof body.phone === "string" && !/^[+]?[0-9]{7,15}$/.test(body.phone))
    throw Error("联系电话需为 7 至 15 位数字，可带 + 国家区号。");
  if (typeof body.xiaohongshu_id === "string" && !/^[a-z0-9_]{6,15}$/.test(body.xiaohongshu_id))
    throw Error("小红书号需为 6 至 15 位英文字母、数字或下划线。");
}
const reason = field("reason", "原因", "textarea", undefined, true);
export const localDate = (v: unknown) => {
  if (!v) return "";
  const d = new Date(str(v));
  return Number.isFinite(+d)
    ? new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : "";
};
const storedDate = (value: string, old: unknown) =>
  old && localDate(old) === value ? str(old) : new Date(value).toISOString();
export function formSpec(
  module: string,
  action: string,
  row: Row = {},
  ids: string[] = [],
): FormSpec {
  const id = encodeURIComponent(str(row.id)),
    base = "product/" + module,
    config = object(row.config);
  const spec: FormSpec = {
    title: action,
    path: base + (id ? "/" + id : ""),
    method: "POST",
    statusPath: module === "cdk" ? "product/overview" : base,
    fields: [],
    initial: {},
    body: () => ({}),
  };
  if (action === "编辑" || action === "新建") {
    spec.method = id ? "PATCH" : "POST";
    if (module === "catalog") {
      spec.fields = [
        field("name", "名称", "text", undefined, true),
        {
          ...field("kind", "商品类型", "select", [
            ["credits", "积分包"],
            ["membership", "会员"],
            ["decoration", "装扮"],
          ]),
          disabled: !!id,
        },
        field("price", "价格（积分）", "text", undefined, true),
        field("credits", "充值积分"),
        field("days", "会员天数", "number"),
        field("label", "权益名称"),
        field("slot", "装扮位置", "select", [
          ["theme", "主题"],
          ["avatar_frame", "头像框"],
          ["bubble", "气泡"],
        ]),
        field("value", "装扮值"),
        field("beneficiary", "受益账号"),
        field("share", "分成比例（%）"),
        field("enabled", "启用", "checkbox"),
      ];
      spec.initial = {
        name: str(row.name),
        kind: str(row.kind) || "credits",
        price: decimal(row.price),
        credits: decimal(config.credits || 100000000),
        days: str(config.days || 30),
        label: str(config.label),
        slot: str(config.slot) || "theme",
        value: str(config.value) || "#8e7cc3",
        beneficiary: str(row.beneficiary_id),
        share: decimal(row.share_bps, 2),
        enabled: String(row.enabled ?? true),
      };
      spec.body = (v) => ({
        name: v.name,
        kind: v.kind,
        price: decimalUnits(v.price),
        config:
          v.kind === "credits"
            ? { credits: decimalUnits(v.credits) }
            : v.kind === "membership"
              ? { days: Number(v.days), label: v.label || v.name.slice(0, 50) }
              : {
                  slot: v.slot,
                  value: v.value,
                  label: v.label || v.name.slice(0, 50),
                },
        enabled: v.enabled === "true",
        beneficiary_id:
          v.kind !== "credits" && v.beneficiary.trim()
            ? v.beneficiary.trim()
            : null,
        share_bps:
          v.kind !== "credits" && v.beneficiary.trim()
            ? decimalUnits(v.share, 2)
            : 0,
      });
    } else if (module === "activities") {
      spec.fields = [
        field("title", "标题", "text", undefined, true),
        field("description", "活动说明", "textarea"),
        field("primary", "初次奖励（积分）"),
        field("secondary", "完成对话奖励（积分）"),
        field("starts", "开始时间", "datetime-local"),
        field("ends", "结束时间", "datetime-local"),
        field("enabled", "启用", "checkbox"),
      ];
      spec.initial = {
        title: str(row.title),
        description: str(row.description),
        primary: decimal(row.primary_reward),
        secondary: decimal(row.secondary_reward),
        starts: localDate(row.starts_at),
        ends: localDate(row.ends_at),
        enabled: String(row.enabled ?? true),
      };
      spec.body = (v) => ({
        title: v.title,
        description: v.description,
        primary_reward: decimalUnits(v.primary),
        secondary_reward: decimalUnits(v.secondary),
        enabled: v.enabled === "true",
        ...(v.starts ? { starts_at: storedDate(v.starts, row.starts_at) } : {}),
        ends_at: v.ends ? storedDate(v.ends, row.ends_at) : null,
      });
    } else if (module === "prices") {
      return priceForm(row);
    } else if (module === "invite-policy") {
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
    }
  } else if (["上架", "下架"].includes(action)) {
    spec.method = "PATCH";
    spec.body = () => ({ enabled: action === "上架" });
  } else if (["通过审核", "驳回", "沙箱通过"].includes(action)) {
    spec.path += "/decision";
    spec.confirm = action === "驳回";
    spec.fields = [{ ...reason, required: action === "驳回" }];
    spec.initial = { reason: "", age_rating: "unrated" };
    if (module === "reviews")
      spec.fields.unshift(
        field("age_rating", "年龄分级", "select", [
          ["unrated", "未分级"],
          ["general", "全年龄"],
          ["adult", "成人"],
        ]),
      );
    spec.body = (v) => ({
      status: action === "驳回" ? "rejected" : "approved",
      reason: module === "reviews" ? v.reason.trim() : v.reason,
      ...(module === "reviews" ? { age_rating: v.age_rating } : {}),
    });
  } else if (action === "下架作品") {
    spec.path += "/takedown";
    spec.confirm = true;
    spec.fields = [reason];
    spec.initial = { reason: "" };
    spec.body = (v) => ({
      revision: row.publication_revision ?? row.revision,
      reason: v.reason.trim(),
    });
  } else if (action === "处理举报") {
    spec.path += "/resolve";
    spec.fields = [
      field("resolution", "处理结论", "textarea", undefined, true),
      field("action", "联动动作", "select", [
        ["none", "仅处理举报"],
        ["hide", "隐藏对象"],
        ["suspend", "停用账号"],
      ]),
    ];
    spec.initial = { resolution: "", action: "none" };
    spec.body = (v) => ({ resolution: v.resolution, action: v.action });
  } else if (action === "确认结算") {
    spec.path += "/settle";
    spec.confirm = true;
  } else if (action === "创建账号") {
    spec.path = base + "/create";
    const hints: Record<string, string> = {
      name: "输入客户昵称或姓名",
      email: "例如 name@example.com",
      password: "设置 8–128 位初始登录密码",
      phone: "选填，7–15 位数字，可带 + 国家区号",
      display_bio: "选填，简要介绍这位客户（最多 2000 字）",
      xiaohongshu: "选填，6–15 位字母、数字或下划线",
    };
    spec.fields = [
      { ...field("name", "显示名", "text", undefined, true), maxLength: 200 },
      { ...field("email", "登录邮箱", "email", undefined, true), maxLength: 254 },
      field("password", "初始密码（8–128 位）", "password", undefined, true),
      ...customerProfileFields,
    ].map(f => ({ ...f, placeholder: hints[f.key] }));
    spec.initial = { name: "", email: "", password: "", phone: "", display_bio: "", display_avatar: "", xiaohongshu: "", is_beta: "false" };
    spec.body = v => ({
      name: v.name.trim(), email: v.email.trim().toLowerCase(), password: v.password, is_beta: v.is_beta === "true",
      ...(v.phone.trim() && { phone: v.phone.trim() }),
      ...(v.xiaohongshu.trim() && { xiaohongshu_id: v.xiaohongshu.trim().toLowerCase() }),
      ...(v.display_bio && { display_bio: v.display_bio }),
      ...(v.display_avatar && { display_avatar: v.display_avatar }),
    });
    spec.validate = validateCustomerContacts;
  } else if (action === "删除客户账号") {
    spec.method = "DELETE";
    spec.destructive = true;
    spec.description = `删除「${str(object(row.display).name) || str(row.id)}」后，账号将从客户列表隐藏，不能再登录，已登录的会话也将失效。历史记录将保留。`;
    spec.body = () => ({ expected_status: row.product_status });
  } else if (action === "编辑客户账号") {
    const name = str(object(row.display).name), beta = String(row.is_beta === true);
    const email = str(row.email), phone = str(row.phone), xhs = str(row.xiaohongshu_id);
    spec.method = "PATCH";
    spec.requireChange = true;
    const bio = str(object(row.display).bio), avatar = str(object(row.display).avatar);
    spec.initial = { display_name: name, display_bio: bio, display_avatar: avatar, email, phone, xiaohongshu: xhs, is_beta: beta };
    spec.fields = [
      { ...field("display_name", "显示名"), maxLength: 200 },
      { ...field("email", "登录邮箱", "email", undefined, Boolean(email)), maxLength: 254,
        disabled: !email, placeholder: email ? undefined : "未开通邮箱登录" },
      ...customerProfileFields,
    ];
    spec.body = v => {
      const changes: Row = {};
      if (v.display_name.trim() !== name.trim()) changes.display_name = v.display_name.trim();
      if (v.display_bio !== bio) changes.display_bio = v.display_bio;
      if (v.display_avatar !== avatar) changes.display_avatar = v.display_avatar;
      if (email && v.email.trim().toLowerCase() !== email.toLowerCase()) changes.email = v.email.trim().toLowerCase();
      if (v.phone.trim() !== phone) changes.phone = v.phone.trim() || null;
      if (v.xiaohongshu.trim().toLowerCase() !== xhs.toLowerCase()) changes.xiaohongshu_id = v.xiaohongshu.trim().toLowerCase() || null;
      if (Object.keys(changes).length) changes.revision = row.revision;
      if (v.is_beta !== beta) {
        changes.is_beta = v.is_beta === "true";
        changes.expected_beta = row.is_beta;
      }
      return changes;
    };
    spec.validate = body => {
      if (body.display_name === "") throw Error("请输入显示名。");
      if (body.email === "") throw Error("请输入登录邮箱。");
      validateCustomerContacts(body);
    };
  } else if (action === "启用账号") {
    spec.method = "PATCH";
    spec.confirm = true;
    spec.body = () => ({ status: "active", expected_status: "suspended" });
  } else if (action === "停用账号") {
    spec.method = "PATCH";
    spec.fields = [reason];
    spec.initial = { reason: "" };
    spec.body = v => ({ status: "suspended", expected_status: "active", reason: v.reason.trim() });
  } else if (action === "批量停用") {
    spec.path = base + "/batch-suspend";
    spec.fields = [reason];
    spec.initial = { reason: "" };
    spec.body = (v) => ({
      ids,
      reason: v.reason.trim(),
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
  } else if (module === "cdk") {
    spec.path = base;
    spec.fields = [field("amount", "兑换积分", "text", undefined, true)];
    spec.initial = { amount: "100" };
    spec.body = (v) => ({ amount: decimalUnits(v.amount), max_uses: 1 });
  } else if (module === "dashboard") {
    spec.path = base + "/push-weights";
    spec.fields = [
      field("multiplier", "倍率", "select", [
        ["15000", "1.5×"],
        ["20000", "2.0×"],
        ["25000", "2.5×"],
        ["30000", "3.0×"],
      ]),
      field("expiry", "有效期", "select", [
        ["7d", "7日"],
        ["30d", "30日"],
        ["permanent", "永久"],
      ]),
      reason,
    ];
    spec.initial = { multiplier: "15000", expiry: "7d", reason: "" };
    spec.body = (v) => ({
      action: action === "撤销加精" ? "revoke" : "boost",
      publication_ids: ids,
      multiplier_bps: Number(v.multiplier),
      expires_in: v.expiry,
      reason: v.reason.trim(),
    });
  }
  return spec;
}
export type PriceModelOption = { model: string; label: string; channel: string; channelLabel: string };
export function priceForm(row: Row, routes: PriceModelOption[] = []): FormSpec {
  const model = str(row.model);
  const channel = model ? routes.find(route => route.model === model)?.channel || "unknown" : "";
  const channelLabels = new Map(routes.map(route => [route.channel, route.channelLabel]));
  if (model && !channelLabels.has(channel)) channelLabels.set(channel, "渠道未记录");
  return {
    title: row.revision ? "编辑客户售价" : "设置客户售价",
    description: "新调用使用启用的售价，历史账单保留当时的价格。",
    method: "POST",
    path: "product/prices",
    statusPath: "product/prices",
    fields: [
      {
        ...field("channel", "接入渠道", "select", model ? [...channelLabels] : [["", "请选择接入渠道"], ...channelLabels]),
        disabled: !!model,
        selectValues: (choice, values) => ({ ...values, channel: choice, model: "" }),
      },
      {
        ...field("model", "公开模型", "select", undefined, true),
        optionsFor: values => model
          ? [[model, routes.find(route => route.model === model)?.label || model]]
          : [["", values.channel ? "请选择已接入的模型" : "请先选择接入渠道"],
             ...routes.filter(route => route.channel === values.channel).map(route => [route.model, route.label] as [string, string])],
        disabled: !!model,
        selectValues: (choice, values) => ({
          ...values,
          model: choice,
          mode: choice === "qwen3.7-plus" && values.mode === "tokens" ? "per_success" : values.mode,
        }),
      },
      field("mode", "计价模式", "select", [
        ["per_success", "每次成功"],
        ["characters", "按字符"],
        ["tokens", "按 Token"],
        ["free", "免费"],
      ]),
      field("unit", "单次价格（积分）"),
      field("input", "每千输入单位积分"),
      field("output", "每千输出单位积分"),
      field("maximum", "单次扣费上限（积分）"),
      field("enabled", "启用此售价", "checkbox"),
    ],
    initial: {
      channel, model,
      mode: str(row.mode) || "per_success",
      unit: decimal(row.unit_price),
      input: decimal(row.input_price),
      output: decimal(row.output_price),
      maximum: decimal(row.max_charge ?? 100000000),
      enabled: String(row.enabled ?? false),
    },
    body: (v) => ({
      model: v.model,
      mode: v.mode,
      unit_price: v.mode === "per_success" ? decimalUnits(v.unit) : 0,
      input_price: ["tokens","characters"].includes(v.mode) ? decimalUnits(v.input) : 0,
      output_price: ["tokens","characters"].includes(v.mode) ? decimalUnits(v.output) : 0,
      max_charge: v.mode === "free" ? 0 : decimalUnits(v.maximum),
      enabled: v.enabled === "true",
      revision: Number(row.revision || 0),
    }),
    validate: (body) => {
      if (!body.model) throw new Error("请选择已接入的模型。");
    },
  };
}
export function visibleFields(
  spec: FormSpec,
  v: Record<string, string>,
): Field[] {
  return spec.fields.filter((f) => {
    if ("kind" in v) {
      if (f.key === "credits") return v.kind === "credits";
      if (f.key === "days") return v.kind === "membership";
      if (["slot", "value"].includes(f.key)) return v.kind === "decoration";
      if (["label", "beneficiary", "share"].includes(f.key))
        return v.kind !== "credits";
    }
    if ("mode" in v) {
      if (f.key === "unit") return v.mode === "per_success";
      if (["input", "output"].includes(f.key)) return ["tokens", "characters"].includes(v.mode);
      if (f.key === "maximum") return v.mode !== "free";
    }
    return true;
  }).map(f => {
    if (spec.path !== "product/prices") return f;
    if (f.optionsFor) return { ...f, options: f.optionsFor(v), disabled: f.disabled || !v.channel };
    if (f.key === "mode" && v.model === "qwen3.7-plus")
      return { ...f, options: f.options?.filter(([mode]) => mode !== "tokens") };
    if (f.key === "input" || f.key === "output") {
      const unit = v.mode === "tokens" ? "Token" : "字符";
      return { ...f, label: "每千" + (f.key === "input" ? "输入" : "输出") + unit + "（积分）" };
    }
    return f;
  });
}
