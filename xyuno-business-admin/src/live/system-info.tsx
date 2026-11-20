import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { adminRequest, object, type Row, type Value } from "./api";
import { Panel } from "./components";
import { useAdmin } from "./session";

function enabled(value: Value | undefined) {
  return typeof value === "boolean" ? (value ? "已启用" : "未启用") : "未提供";
}

function Fields({ title, items }: { title: string; items: [string, string][] }) {
  return (
    <Panel title={title}>
      <dl className="divide-y">
        {items.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-6 py-2 text-sm">
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

export function SystemInfo() {
  const { token } = useAdmin();
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<Row>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError("");
    adminRequest(token, "product/overview").then(result => {
      if (active) setData(object(result.capabilities));
    }, reason => {
      if (active) setError(reason.message);
    });
    return () => { active = false; };
  }, [token, version]);

  const payments = object(data?.payments);
  const identity = object(data?.identity_verification);
  const mode = payments.mode === "sandbox" ? "沙箱" : payments.mode;
  return (
    <>
      <h1 className="text-2xl font-bold">系统信息</h1>
      <section aria-labelledby="feature-status" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="feature-status" className="text-lg font-semibold">功能状态</h2>
            <p className="text-sm text-muted-foreground">当前生效的功能与服务策略，只读。</p>
          </div>
          <Button variant="outline" disabled={!data && !error} onClick={() => setVersion(v => v + 1)}>刷新</Button>
        </div>
        {error ? <p role="alert" className="text-destructive">{error}</p>
          : !data ? <p role="status">正在读取功能状态…</p>
          : !Object.keys(data).length ? <p>暂无功能状态</p>
          : <div className="grid items-start gap-4 lg:grid-cols-2">
            <Fields title="社交与账号" items={[
              ["社交功能", enabled(data.social)], ["人工审核", enabled(data.manual_moderation)],
              ["账号安全", enabled(data.account_safety)], ["实名认证", enabled(identity.available)],
              ...(typeof identity.reason === "string" && identity.reason ? [["实名验证说明", identity.reason] as [string, string]] : []),
            ]} />
            <Fields title="支付与提现" items={[
              ["支付模式", typeof mode === "string" ? mode : "未提供"], ["支付服务", enabled(payments.available)],
              ["真实支付", enabled(payments.real_payment)], ["真实提现", enabled(payments.real_withdrawal)],
            ]} />
            <Fields title="通知渠道" items={[
              ["邮件通知", enabled(data.email_delivery)], ["推送通知", enabled(data.push_notifications)],
            ]} />
            <Fields title="事件与历史记录" items={[
              ["持久事件", enabled(data.durable_events)],
              ["历史保留期限", typeof data.history_retention_days === "number" ? data.history_retention_days + " 天" : "未提供"],
            ]} />
          </div>}
      </section>
    </>
  );
}
