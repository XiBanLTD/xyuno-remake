import { MetricHelp } from "./metric-help";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useBlocker } from "@tanstack/react-router";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { avatarFromFile } from "./account-avatar";
import { RightDrawer } from "@/components/shared/right-drawer";
import { GuardedDialog } from "@/components/shared/dialog";
import {
  adminRequest,
  ApiError,
  decimal,
  object,
  str,
  type Row,
  type Value,
} from "./api";
import { supportsReplay, visibleFields, type FormSpec } from "./forms";
import { useAdmin } from "./session";
import { inviteRuleName } from "./invite-content";
import { actionNames, conclusionNames, targetNames } from "./workflows/labels";

const labels: Record<string, string> = {
  source_id: "来源业务编号",
  source_version: "来源版本",
  reviewed_by: "审核人",
  decided_at: "决定时间",
  conclusion: "审核结论",
  disposition: "处置方案",
  action: "执行动作",
  action_results: "处置结果",
  target_revision: "举报时目标版本",
  target_review_id: "举报时待审轮次",
  archive_receipt: "归档回执编号",
  reviews: "待审作品",
  creators: "创作者申请",
  reports: "举报",
  tickets: "客服工单",
  withdrawals: "沙箱提现",
  participations: "活动申请",
  earnings: "收益结算",
  capabilities: "业务能力",
  social: "社交功能",
  durable_events: "持久事件",
  manual_moderation: "人工审核",
  account_safety: "账号安全",
  payments: "支付能力",
  identity_verification: "实名认证",
  email_delivery: "邮件通知",
  push_notifications: "推送通知",
  history_retention_days: "历史保留天数",
  refreshed_at: "更新时间",
  work_id: "源作品",
  publication_id: "作品",
  operator_read_at: "客服阅读时间",
  feature: "功能",
  calls: "调用次数",
  users: "人数",
  success_rate: "成功率",
  average_ms: "平均耗时（毫秒）",
  failures: "失败次数",
  cancelled: "取消次数",
  failure_reasons: "失败原因",
  error_code: "错误码",
  count: "次数",
  captured_at: "采样时间",
  registered: "注册人数",
  cohort: "注册日期",
  d1_rate: "次日留存",
  d3_rate: "3日留存",
  d7_rate: "7日留存",
  d14_rate: "14日留存",
  d30_rate: "30日留存",
  source: "来源",
  segment: "用户分层",
  old_multiplier_bps: "原权重（基点）",
  new_multiplier_bps: "新权重（基点）",
  interaction_sources: "互动来源",
  weight_audits: "最近权重变更",
  trend_7d: "7日趋势",
  id: "ID",
  name: "名称",
  title: "标题",
  subject: "主题",
  status: "状态",
  review_status: "审核状态",
  product_status: "账号状态",
  is_beta: "内测标记",
  state: "状态",
  tenant_id: "租户",
  account_id: "账号",
  account_name: "账号名称",
  created_at: "创建时间",
  updated_at: "更新时间",
  reason: "原因",
  statement: "申请说明",
  evidence: "参与资料",
  resolution: "处理结论",
  requested_visibility: "申请可见范围",
  source_revision: "提交版本",
  revision: "版本",
  kind: "类型",
  content: "内容",
  snapshot: "送审快照",
  display: "用户资料",
  email: "邮箱",
  phone: "联系手机号",
  prompt_tokens: "输入 Token",
  completion_tokens: "输出 Token",
  total_tokens: "总 Token",
  upstream_user_id: "上游用户 UID",
  avatar: "头像",
  online: "在线人数",
  total: "总数",
  online_ms: "在线毫秒",
  last_active_at: "最近活跃",
  registration_source: "注册来源",
  xiaohongshu_id: "小红书号",
  days: "每日活跃",
  actions: "操作记录",
  messages: "消息",
  text: "正文",
  sender_type: "发送方",
  operator_id: "操作员",
  is_read: "已读",
  amount: "金额（积分）",
  price: "价格（积分）",
  balance: "余额（积分）",
  available: "可用积分",
  reserved: "预留积分",
  held: "冻结积分",
  charged: "实际扣费",
  operation_id: "操作编号",
  request_id: "请求编号",
  purpose: "用途",
  input_characters: "输入字符数",
  output_characters: "输出字符数",
  usage: "实际用量",
  unit_price: "单次价格",
  input_price: "输入价格",
  output_price: "输出价格",
  max_charge: "最高扣费",
  primary_reward: "初次奖励",
  secondary_reward: "对话奖励",
  bind_reward: "绑定奖励",
  conversation_reward: "会话奖励",
  enabled: "启用",
  config: "权益配置",
  beneficiary_id: "受益账号",
  share_bps: "分成（基点）",
  mode: "计费模式",
  model: "模型",
  code: "兑换码",
  share_text: "邀请文案",
  policy_tenant_id: "邀请规则",
  used_by: "使用者",
  used_at: "使用时间",
  starts_at: "开始时间",
  ends_at: "结束时间",
  available_at: "可结算时间",
  settled_at: "结算时间",
  order_id: "订单",
  activity_id: "活动",
  target_type: "举报对象类型",
  target_id: "举报对象",
  target_account_id: "被举报账号",
  ledger: "账本",
  executions: "调用明细",
  wallet: "钱包",
  account: "账号",
  results: "逐项结果",
  succeeded: "成功数",
  skipped: "跳过数",
  timezone: "时区",
  next_day: "下一页日期",
  next_cursor: "下一页游标",
  publication_revision: "作品版本",
  conversation_turns: "对话轮次",
  likes: "点赞",
  collections: "收藏",
  heat: "热度",
  multiplier: "权重",
  review_assets: "授权图片",
  introduction: "简介",
  subtitle: "副标题",
  identity: "身份",
  personality: "性格",
  scenario: "场景",
  opening: "开场白",
  before: "前置描述词",
  after: "后置描述词",
  prompt: "故事提示词",
  plotRules: "剧情规则",
  replyStyle: "回复风格",
  authorNote: "作者的话",
  cast: "角色阵容",
  chapters: "章节",
  tags: "标签",
  categories: "分类",
  presentation: "卡面展示",
  variables: "变量",
  artwork: "图片布局",
  credits: "积分",
  label: "名称",
  slot: "位置",
  value: "值",
  age_rating: "年龄分级",
};
export const label = (key: string) => labels[key] || key;
const statusNames: Record<string, string> = {
  pending: "待处理",
  open: "待处理",
  answered: "已回复",
  closed: "已关闭",
  resolved: "已处理",
  approved: "已通过",
  rejected: "已驳回",
  cancelled: "已撤回",
  published: "已发布",
  withdrawn: "已下架",
  active: "正常",
  suspended: "已停用",
  deactivated: "已注销",
  paused: "暂停",
  deleted: "已删除",
  settled: "已结算",
  completed: "已完成",
  public: "公开",
  unlisted: "链接可见",
  private: "私有",
  credits: "积分包",
  membership: "会员",
  decoration: "装扮",
  sandbox: "沙箱",
};
const amounts = new Set([
  "amount",
  "price",
  "balance",
  "available",
  "reserved",
  "held",
  "charged",
  "unit_price",
  "input_price",
  "output_price",
  "max_charge",
  "primary_reward",
  "secondary_reward",
  "bind_reward",
  "conversation_reward",
  "credits",
]);
export function display(value: Value | undefined, key = ""): string {
  if (key === "policy_tenant_id") return inviteRuleName(str(value));
  if (key === "share_text") return str(value);
  if (value == null) return "—";
  if (key === "action" || key === "disposition") return actionNames[str(value)] || str(value);
  if (key === "conclusion") return conclusionNames[str(value)] || str(value);
  if (key === "target_type") return targetNames[str(value)] || str(value);
  if (key === "status" && value === "applied") return "已生效";
  if (key === "is_beta") return value === true ? "内测" : "普通";
  if (key === "registration_source") return ({ admin: "后台创建", xiaohongshu: "小红书", invitation: "邀请码" }[str(value)] || str(value) || "—");
  if (typeof value === "boolean") return value ? "是" : "否";
  if (amounts.has(key)) return decimal(value);
  if (typeof value === "object") return JSON.stringify(value);
  if (key.endsWith("_at") && Number.isFinite(Date.parse(str(value))))
    return new Date(str(value)).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
    });
  return statusNames[str(value)] || str(value);
}
export const title = (r: Row) =>
  str(
    r.name ||
      r.title ||
      r.subject ||
      r.model ||
      object(r.snapshot).name ||
      r.account_name ||
      object(r.display).name ||
      r.code ||
      r.id,
  );
export function DataView({ data, metricHelp }: { data: unknown; metricHelp?: Record<string, string> }) {
  if (Array.isArray(data))
    return (
      <div className="grid gap-3">
        {data.length ? (
          data.map((item, i) => (
            <div key={i} className="rounded border p-3">
              <DataView data={item} />
            </div>
          ))
        ) : (
          <p className="text-muted-foreground">暂无记录</p>
        )}
      </div>
    );
  if (!data || typeof data !== "object")
    return (
      <span className="whitespace-pre-wrap break-words">
        {display(data as Value)}
      </span>
    );
  return (
    <dl className="dialog-fields grid gap-3">
      {Object.entries(object(data))
        .filter(
          ([k]) => !["next_cursor", "next_day", "review_assets"].includes(k),
        )
        .map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-sm text-muted-foreground">{label(k)}{metricHelp?.[k] && <MetricHelp label={label(k)} description={metricHelp[k]} />}</dt>
            <dd className="whitespace-pre-wrap break-words">
              {v && typeof v === "object" ? (
                <details>
                  <summary className="cursor-pointer">
                    查看{label(k)}
                    {Array.isArray(v) ? `（${v.length}）` : ""}
                  </summary>
                  <div className="mt-2 border-l pl-3">
                    <DataView data={v} />
                  </div>
                </details>
              ) : (
                display(v, k)
              )}
            </dd>
          </div>
        ))}
    </dl>
  );
}
export function Choice({
  value,
  onChange,
  options,
  label: caption,
  disabled = false,
  inline = false,
}: {
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
  label: string;
  disabled?: boolean;
  inline?: boolean;
}) {
  return (
    <label className={inline ? "min-w-0 flex-[1_1_8.5rem] text-sm" : "grid gap-2 text-sm"}>
      <span className={inline ? "sr-only" : undefined}>{caption}</span>
      <Select
        value={value || "__all"}
        onValueChange={(v) => onChange(v === "__all" ? "" : v)}
        disabled={disabled}
      >
        <SelectTrigger className={inline ? "w-full gap-1.5 data-[size=default]:h-10" : "w-full"} aria-label={inline ? caption : undefined}>
          {inline && <span aria-hidden="true" className="text-muted-foreground">{caption}</span>}
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, t]) => (
            <SelectItem key={v} value={v || "__all"}>
              {t}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
export function ActionDialog({
  spec,
  children,
  drawer = false,
  inlineLabels = false,
  onClose,
  onSaved,
}: {
  spec: FormSpec;
  children?: ReactNode;
  inlineLabels?: boolean;
  drawer?: boolean;
  onClose: () => void;
  onSaved: (result: Row) => void;
}) {
  const fieldRowClass = inlineLabels
    ? "grid grid-cols-[5em_minmax(0,1fr)] items-baseline gap-x-2 gap-y-2 text-sm"
    : "grid gap-2 text-sm";
  const caption = (label: string) => <span className={inlineLabels ? "text-end font-medium" : undefined}>
    {label}{inlineLabels && <span aria-hidden="true">：</span>}
  </span>;
  const Container = drawer ? RightDrawer : GuardedDialog;
  const { token } = useAdmin();
  const [value, setValue] = useState(spec.initial),
    [busy, setBusy] = useState(false),
    [unknown, setUnknown] = useState(false),
    [status, setStatus] = useState<Row>(),
    [error, setError] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  const [processingAvatar, setProcessingAvatar] = useState(false);
  const locked = processingAvatar || busy || unknown;
  const last = useRef<{ body: Row; key: string; method: string; path: string; statusPath: string } | undefined>(undefined);
  const active = useRef(false);
  const checkStatus = unknown && !!last.current && !supportsReplay(last.current.method, last.current.path);
  const signature = (v: Record<string, string>) => {
    try {
      return JSON.stringify(spec.body(v));
    } catch {
      return JSON.stringify(v);
    }
  };
  const dirty = signature(value) !== signature(spec.initial);
  const finished = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: () => !finished.current && (locked || dirty),
    enableBeforeUnload: () => !finished.current && (locked || dirty),
    withResolver: true,
  });
  useEffect(() => {
    if (blocker.status === "blocked" && locked) blocker.reset();
  }, [blocker, locked]);
  useEffect(() => {
    if (!locked) return;
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [locked]);
  async function submit() {
    if (active.current || processingAvatar || (spec.requireChange && !dirty && !unknown)) return;
    active.current = true;
    try {
      if (checkStatus) {
        setBusy(true);
        setError("");
        setStatus(undefined);
        setStatus(await adminRequest(token, last.current!.statusPath));
        return;
      }
      const body = unknown ? last.current!.body : spec.body(value);
      if (!unknown) spec.validate?.(body);
      if (spec.confirm && !confirmed) {
        setConfirmed(true);
        return;
      }
      if (!unknown && (!last.current || last.current.method !== spec.method ||
          last.current.path !== spec.path || JSON.stringify(last.current.body) !== JSON.stringify(body))) {
        last.current = { body: structuredClone(body), key: crypto.randomUUID(), method: spec.method, path: spec.path, statusPath: spec.statusPath };
      }
      const operation = last.current!;
      setBusy(true);
      setError("");
      const result = await adminRequest(token, operation.path, operation.method, operation.body, operation.key);
      setUnknown(false);
      finished.current = true;
      onSaved(result);
    } catch (e) {
      const message = (e as Error).message +
          (e instanceof ApiError && e.status === 409
            ? " 请取消当前编辑并刷新记录，确认最新版本后重新操作。"
            : "") +
          (e instanceof ApiError && e.retryAfter
            ? " 请等待 " + e.retryAfter + " 秒后重试。"
            : "");
      if (spec.path.startsWith("product/registration-invites") && e instanceof ApiError &&
          ["unauthorized", "permission_denied", "management_unavailable"].includes(e.code)) {
        toast.error(message);
      } else {
        setError(message);
      }
      if (checkStatus) return;
      if (!(e instanceof ApiError && e.uncertain)) last.current = undefined;
      setUnknown(
        e instanceof ApiError && e.uncertain && ![409, 429].includes(e.status),
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Container
        title={spec.title}
        description={
          spec.description || (spec.title === "启用账号"
            ? "启用后用户需要重新登录。"
            : spec.title === "沙箱通过"
              ? "此操作不会产生真实打款。"
              : undefined)
        }
        dirty={dirty}
        busy={locked}
        onClose={onClose}
        footer={
          <>
          {checkStatus && status && <Button type="button" variant="outline" disabled={busy} onClick={() => {
            finished.current = true;
            onClose();
          }}>已核对状态，关闭</Button>}
          <Button form="live-action" type="submit" variant={spec.destructive ? "destructive" : "default"} disabled={processingAvatar || busy || (spec.requireChange && !dirty && !unknown)}>
            {busy
              ? (checkStatus ? "查询中…" : "提交中…")
              : unknown
                ? (checkStatus ? "查询业务状态" : "重试原请求")
                : confirmed
                  ? "确认执行"
                  : spec.destructive ? "确认删除" : spec.requireChange ? "保存修改" : "提交"}
          </Button>
          </>
        }
      >
        <form
          id="live-action"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {visibleFields(spec, value).map((f) => (
            <div key={f.key}>
              {f.type === "select" ? (
                <Choice
                  label={f.label}
                  value={value[f.key]}
                  options={f.options || []}
                  disabled={locked || f.disabled}
                  onChange={(v) => {
                    setValue({ ...value, [f.key]: v });
                    setConfirmed(false);
                  }}
                />
              ) : f.type === "avatar" ? (
                <div className={fieldRowClass}>
                  <label className={inlineLabels ? "text-end" : undefined} htmlFor="account-avatar">{caption(f.label)}</label>
                  <div className="grid min-w-0 gap-2">
                    {value[f.key] && <img src={value[f.key]} alt="当前头像" referrerPolicy="no-referrer" className="size-14 rounded-full object-cover" />}
                    <Input id="account-avatar" type="file" accept="image/png,image/jpeg,image/gif,image/webp" disabled={locked}
                      onChange={async event => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (!file) return;
                        setProcessingAvatar(true);
                        setError("");
                        try {
                          const avatar = await avatarFromFile(file);
                          setValue(previous => ({ ...previous, [f.key]: avatar }));
                        } catch (failure) {
                          setError((failure as Error).message);
                        } finally {
                          setProcessingAvatar(false);
                        }
                      }} />
                    {processingAvatar && <p role="status">正在处理头像…</p>}
                    {value[f.key] && <Button type="button" variant="outline" className="justify-self-start" disabled={locked}
                      onClick={() => setValue(previous => ({ ...previous, [f.key]: "" }))}>移除头像</Button>}
                  </div>
                </div>
              ) : f.type === "checkbox" ? (
                <label
                  htmlFor={`live-action-${f.key}`}
                  className={inlineLabels ? fieldRowClass : "inline-flex min-h-7 items-center gap-2.5 text-sm"}
                >
                  {inlineLabels && caption(f.label)}
                  <Checkbox
                    id={`live-action-${f.key}`}
                    className="rounded"
                    checked={value[f.key] === "true"}
                    disabled={locked || f.disabled}
                    onCheckedChange={(checked) => {
                      setValue({ ...value, [f.key]: String(checked === true) });
                      setConfirmed(false);
                    }}
                  />
                  {!inlineLabels && f.label}
                </label>
              ) : (
                <label className={fieldRowClass}>
                  {caption(f.label)}
                  {f.type === "textarea" ? (
                    <Textarea
                      maxLength={f.maxLength}
                      value={value[f.key] || ""}
                      disabled={locked || f.disabled}
                      required={f.required}
                      onChange={(e) => {
                        setValue({ ...value, [f.key]: e.target.value });
                        setConfirmed(false);
                      }}
                    />
                  ) : (
                    <Input
                      type={f.type || "text"}
                      placeholder={f.placeholder}
                      autoComplete={f.type === "password" ? "new-password" : undefined}
                      minLength={f.type === "password" ? 8 : undefined}
                      maxLength={f.type === "password" ? 128 : f.maxLength}
                      value={value[f.key] || ""}
                      disabled={locked || f.disabled}
                      required={f.required}
                      onChange={(e) => {
                        setValue({ ...value, [f.key]: e.target.value });
                        setConfirmed(false);
                      }}
                    />
                  )}
                </label>
              )}
            </div>
          ))}
          {spec.path.startsWith("product/reviews/") && (
            <div className="flex flex-wrap gap-2">
              {[
                "封面与内容不符",
                "含成年人向元素",
                "涉嫌搬运他人作品",
                "信息不完整",
              ].map((reason) => (
                <Button
                  key={reason}
                  type="button"
                  variant="outline"
                  disabled={locked}
                  onClick={() => {
                    setValue({ ...value, reason });
                    setConfirmed(false);
                  }}
                >
                  {reason}
                </Button>
              ))}
            </div>
          )}
          {confirmed && <p role="status">请确认本次{spec.title}操作。</p>}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {unknown && (
            <p>
              {checkStatus ? "请求结果尚未确认，请查询并核对业务状态。" : "请求结果尚未确认。重试将使用原参数和原幂等键。"}
            </p>
          )}
          {checkStatus && status && <section><h3>当前业务状态</h3><DataView data={status} /></section>}
        </form>
        {children}
      </Container>
      <AlertDialog open={blocker.status === "blocked" && !locked}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
            <AlertDialogDescription>
              有未保存的修改，关闭后将放弃这些修改。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => blocker.reset?.()}>
              继续编辑
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => blocker.proceed?.()}>
              放弃修改
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
export function Panel({
  title: caption,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{caption}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
