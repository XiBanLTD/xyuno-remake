import { Checkbox } from '@/components/ui/checkbox'
import { DatePicker } from "@xinyuzhou/admin-ui/date-picker";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { displayChinaTime } from "@/lib/utils";
import { Workbench } from "./workbench";
import { BoardCharts } from "./board-charts";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useSession } from "@/api/session";
import { display, type RecordValue } from "@/api/client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  auditDay as chinaDay,
  defaultAuditRange,
  auditRangeError,
  type AuditSummary,
  type AuditPageData,
} from "@/api/audit";
import { StatusBadge } from "@/components/shared/status-badge";

export const records = (value: unknown): RecordValue[] | undefined =>
  Array.isArray(value)
    ? value.filter((item) => item && typeof item === "object")
    : undefined;

function Destination({
  id,
  queue,
  children,
}: {
  id: string;
  queue?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      className="rounded-sm text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2"
      to="/$module"
      params={{ module: id }}
      search={queue ? { queue } : {}}
    >
      {children}
    </Link>
  );
}

export function licenseSummary(items: RecordValue[]) {
  return [
    ["当前可用", items.filter((r) => r.biz_status === "available").length],
    [
      "待正式激活",
      items.filter(
        (r) =>
          r.status !== "unknown" &&
          !r.formal_activated_count &&
          r.status !== "activated",
      ).length,
    ],
    ["绑定不一致", items.filter((r) => r.binding_matches === false).length],
    ["尚未核实绑定", items.filter((r) => r.binding_matches == null).length],
  ] as const;
}

export function Workspace({ dashboard }: { dashboard: boolean }) {
  const { platform, bootstrap, preview } = useSession();
  const root = preview || bootstrap?.principal.role === "superadmin";
  const [refresh, setRefresh] = useState(0);
  const search = useSearch({ strict: false }) as Record<
    string,
    string | undefined
  >;
  const navigate = useNavigate(),
    defaults = defaultAuditRange();
  const from = search.from || defaults.from,
    end = search.to || defaults.to;
  const days = (Date.parse(end) - Date.parse(from)) / 86400000 + 1;
  const [compare, setCompare] = useState(true);
  const [summary, setSummary] = useState<AuditSummary>();
  const [audit, setAudit] = useState<RecordValue[]>();
  const [auditError, setAuditError] = useState(""),
    [auditLoading, setAuditLoading] = useState(false);
  const validation = auditRangeError(from, end);
  const changeRange = (first: string, last: string) =>
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, from: first, to: last }),
    });
  useEffect(() => {
    setSummary(undefined);
    setAudit(undefined);
  }, [platform, from, end, compare, validation]);
  useEffect(() => {
    setAuditError("");
    if (!platform || validation) {
      setAuditLoading(false);
      return;
    }
    const abort = new AbortController();
    setAuditLoading(true);
    const params = new URLSearchParams({
      from,
      to: end,
      mode: "summary",
      compare: String(compare),
    });
    platform
      .request<AuditSummary>("/audit?" + params, undefined, abort.signal)
      .then((result) => {
        if (abort.signal.aborted) return;

        return platform.request<AuditPageData>(
          "/audit?" +
            new URLSearchParams({
              from,
              to: end,
              as_of: result.as_of,
              limit: "6",
            }),
          undefined,
          abort.signal,
        ).then(page => ({page,result}));
      })
      .then(
        (page) => {
          if (!abort.signal.aborted && page) { setSummary(page.result); setAudit(page.page.items); }
        },
        (error) => {
          if (!abort.signal.aborted) { if ([401,403].includes(error.status)) { setSummary(undefined); setAudit(undefined); } setAuditError(error.message); }
        },
      )
      .finally(() => {
        if (!abort.signal.aborted) setAuditLoading(false);
      });
    return () => abort.abort();
  }, [platform, from, end, compare, refresh, validation]);
  const [data, setData] = useState<Record<string, RecordValue>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [readAt, setReadAt] = useState("");
  useEffect(() => {
    setData({});
    setReadAt("");
  }, [platform,root]);
  const [resourceBusy,setResourceBusy] = useState(false);
  useEffect(() => {
    setErrors({});
    if (!platform) return;
    const abort = new AbortController();
    setResourceBusy(true);
    const paths = root
      ? ["access", "licenses", "apps", "benchmark"]
      : ["access"];
    void Promise.all(
      paths.map(async (key) => {
        try {
          const result = await platform.request(
            "/" + key,
            undefined,
            abort.signal,
          );
          if (!abort.signal.aborted)
            setData((current) => ({ ...current, [key]: result }));
        } catch (e) {
          if (!abort.signal.aborted && [401,403].includes((e as {status?:number}).status ?? 0)) setData(current => { const next = {...current}; delete next[key]; return next; });
          if (!abort.signal.aborted)
            setErrors((current) => ({
              ...current,
              [key]: (e as Error).message,
            }));
        }
      }),
    ).then(() => {
      if (!abort.signal.aborted) setResourceBusy(false);
      if (!abort.signal.aborted)
        setReadAt(new Date().toLocaleTimeString("zh-CN"));
    });
    return () => abort.abort();
  }, [platform, refresh, root]);
  const apps = records(data.access?.applications),
    devices = records(data.access?.devices);
  const licenses = records(data.licenses?.items),
    upstream = records(data.apps?.items);
  const unavailable = (key: string) =>
    key === "audit"
      ? validation ||
        auditError ||
        (auditLoading ? <DeferredLoading>正在读取…</DeferredLoading> : "暂无操作记录")
      : preview
        ? "登录后读取"
        : errors[key] || (data[key] ? "此快照缺少数据" : <DeferredLoading>正在读取…</DeferredLoading>);
  const metrics = [
    {
      title: "代理商",
      id: "dealers",
      value: records(data.access?.accounts)?.filter((r) => r.role === "dealer")
        .length,
      source: "access",
    },
    {
      title: "平台应用",
      id: "applications",
      value: apps?.length,
      source: "access",
    },
    {
      title: "设备 SK",
      id: "devices",
      value: devices?.length,
      source: "access",
    },
    ...(root
      ? [
          {
            title: "授权设备",
            id: "licenses",
            value: licenses?.length,
            source: "licenses",
          },
        ]
      : []),
  ];
  const bench = data.benchmark;
  const queues = [
    ...(root
      ? [
          {
            title: "绑定不一致的设备",
            id: "licenses",
            count: licenses?.filter((r) => r.binding_matches === false).length,
            key: "licenses",
          },
          {
            title: "待同步或需核实的上游应用",
            id: "upstream",
            count: upstream?.filter((r) =>
              ["pending", "failed", "uncertain"].includes(String(r.sync_state)),
            ).length,
            key: "apps",
          },
        ]
      : []),
    {
      title: "所选日期内待核实操作",
      id: "audit",
      count:
        summary?.statuses.find((row) => row.status === "uncertain")?.count ??
        (summary ? 0 : undefined),
      key: "audit",
    },
  ];
  const context = [
    [
      "启用账号",
      records(data.access?.accounts)?.filter(
        (r) => r.role === "dealer" && !r.disabled,
      ).length,
    ],
    ["启用应用", apps?.filter((r) => !r.disabled).length],
    ["启用设备", devices?.filter((r) => !r.disabled).length],
    ["当前可用", licenses?.filter((r) => r.biz_status === "available").length],
  ] as const;
  return (
    <div className="board">
      <section className="board-tools">
        <div>
          <small>
            {bootstrap?.principal.name || "布局预览"} ·{" "}
            {root ? "平台资源" : "租户资源"}
            {readAt ? " · 最近读取 " + readAt : ""}
          </small>
          <Button
            size="sm"
            variant="outline"
            disabled={preview || auditLoading || resourceBusy || !readAt}
            onClick={() => setRefresh((v) => v + 1)}
          >
            刷新数据
          </Button>
        </div>
        {
          <div>
            <span className="text-xs">统计日期</span>
            <div className="board-period">
              {[7, 30, 90].map((n) => (
                <button
                  key={n}
                  aria-pressed={days === n}
                  onClick={() =>
                    changeRange(
                      chinaDay(
                        Date.parse(end + "T00:00:00+08:00") -
                          (n - 1) * 86400000,
                      ),
                      end,
                    )
                  }
                >
                  近 {n} 天
                </button>
              ))}
            </div>
            <DatePicker label="开始日期" value={from} max={end} required
              onChange={date => changeRange(date, end)} />
            <DatePicker label="结束日期" value={end} max={chinaDay(Date.now())} required
              onChange={date => changeRange(from, date)} />
            <label className="flex items-center gap-2 text-xs">
              <Checkbox

                checked={compare}
                onCheckedChange={(e) => setCompare((e === true))}
              />
              对比前一周期
            </label>
          </div>
        }
      </section>
      {(auditError && summary || Object.keys(errors).some(key => data[key])) && <p role="alert">部分数据刷新失败。{[auditError, ...Object.values(errors)].filter(Boolean).join(" · ")}</p>}
      <BoardCharts
        summary={
          !validation && summary?.from === from && summary.to === end
            ? summary
            : undefined
        }
        apps={apps}
        devices={devices}
        compare={compare}
        loading={auditLoading && !summary}
        error={validation || auditError}
      />
      <h2 className="text-sm font-semibold">当前资源快照</h2>
      <section className="board-kpis" aria-label="资源指标">
        {metrics.map((m, i) => {
          const [label, part] = context[i];
          return (
            <Link
              className="board-kpi"
              key={m.id}
              to="/$module"
              params={{ module: m.id }}
            >
              <span>{m.title} ↗</span>
              <strong>{m.value ?? "—"}</strong>
              <p>
                {part === undefined
                  ? unavailable(m.source)
                  : label + " " + part + " / " + m.value}
              </p>
              <div className="board-track">
                <i
                  style={{
                    width:
                      (m.value && part !== undefined
                        ? (100 * part) / m.value
                        : 0) + "%",
                  }}
                />
              </div>
            </Link>
          );
        })}
      </section>
      {dashboard ? (
        <>
          {root && (
            <section className="board-panel">
              <header>
                <h2>授权检查</h2>
                <Destination id="licenses">查看 SN ↗</Destination>
              </header>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {licenses
                  ? licenseSummary(licenses).map(([k, v]) => (
                      <div key={k}>
                        <small>{k}</small>
                        <p className="text-xl font-semibold">{v}</p>
                      </div>
                    ))
                  : unavailable("licenses")}
              </div>
            </section>
          )}
          {root && (
            <Card>
              <CardHeader>
                <CardTitle>最近一次对话压测</CardTitle>
                <CardDescription>
                  {bench?.started_at ? display(bench.started_at) + " · " : ""}
                  历史测试记录
                </CardDescription>
              </CardHeader>
              <CardContent>
                {bench?.available ? (
                  <div className="grid gap-4 sm:grid-cols-4">
                    {[
                      [
                        "成功请求",
                        display(bench.successful) +
                          " / " +
                          display(bench.requests),
                      ],
                      [
                        "首文本 P95（秒）",
                        display((bench.ttft_seconds as RecordValue)?.p95),
                      ],
                      ["总耗时（秒）", display(bench.elapsed_seconds)],
                      [
                        "编号回忆正确",
                        display(bench.second_turn_correct) +
                          " / " +
                          display(bench.second_turn_count),
                      ],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <p className="text-xs text-muted-foreground">{label}</p>
                        <strong className="text-xl">{value}</strong>
                      </div>
                    ))}
                  </div>
                ) : bench ? (
                  "暂无历史测试记录"
                ) : (
                  unavailable("benchmark")
                )}
              </CardContent>
            </Card>
          )}
        </>
      ) : (
        <Workbench
          queues={queues}
          periodSearch={{ from, to: end, as_of: summary?.as_of }}
          root={root}
          unavailable={unavailable}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            {dashboard ? "默认应用配置" : "所选日期内最近操作"}
          </CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {dashboard
            ? [
                ["默认应用", bootstrap?.settings?.app_code],
                ["设备型号", bootstrap?.settings?.device_code],
                ["对话变量", bootstrap?.settings?.conversation_variable],
              ].map(([k, v]) => (
                <div
                  key={String(k)}
                  className="flex justify-between py-2 text-sm"
                >
                  <span>{String(k)}</span>
                  {display(v)}
                </div>
              ))
            : audit
              ? audit.length
                ? audit.slice(0, 6).map((r, i) => (
                    <div
                      key={i}
                      className="grid gap-2 py-2 text-sm sm:grid-cols-3"
                    >
                      <span>{display(r.action)}</span>
                      <span>
                        <StatusBadge value={r.status} />
                      </span>
                      <span className="text-muted-foreground">
                        {displayChinaTime(r.created_at)}
                      </span>
                    </div>
                  ))
                : "暂无操作记录"
              : auditError || (auditLoading ? <DeferredLoading>正在读取…</DeferredLoading> : "暂无操作记录")}
        </CardContent>
      </Card>
    </div>
  );
}
