import { object, str, type Row } from "../../infra/api";
import { createFormSpec, field, reason, type FormSpec } from "../../shared/forms/model";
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

export function customerForm(module: string, action: string, row: Row = {}, ids: string[] = []): FormSpec {
  const base = "product/" + module;
  const spec = createFormSpec(module, action, row);
  if (action === "创建账号") {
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
  }
  return spec;
}
