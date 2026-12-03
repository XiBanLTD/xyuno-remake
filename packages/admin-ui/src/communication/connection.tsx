import { useCommunicationNotices } from "./request-notices";
import { SelectControl } from '../select-control'
import { DatePicker } from "../date-picker";
import { defaultTablePageSize, DeferredLoading, FilterField } from "@xinyuzhou/admin-ui";
import { useEffect, useState } from "react";
import type { AdminClient } from "./client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Form } from "./editor";
import {
  root,
  directions,
  label,
  time,
  version,
  useRead,
  type Audit,
  type Catalog,
  type Detail,
  type Page,
} from "./model";
import {
  Diff,
  Field,
  Pager,
  ProfileView,
  Reports,
  Table,
  selectClass,
} from "./views";

const tabs = [
  "概览",
  "配置版本",
  "节点状态",
  "测试与发布记录",
  "证书与凭据",
  "审计",
] as const;
type Tab = (typeof tabs)[number];
function Action({
  text,
  why,
  onClick,
}: {
  text: string;
  why?: string;
  onClick: () => void;
}) {
  return (
    <div className="grid content-start gap-1">
      <Button
        variant="outline"
        size="sm"
        disabled={Boolean(why)}
        onClick={onClick}
      >
        {text}
      </Button>
      {why && <small className="max-w-44 text-muted-foreground">{why}</small>}
    </div>
  );
}
export function Connection({
  detail: d,
  client,
  catalog,
  tick,
  onOpen,
  initialOperation,
  initialRevision,
}: {
  detail: Detail;
  client: AdminClient;
  catalog: Catalog;
  tick: number;
  onOpen: (f: Form) => void;
  initialOperation?: string;
  initialRevision?: number;
}) {
  const [tab, setTab] = useState<Tab>(
    initialOperation ? "测试与发布记录" : initialRevision ? "配置版本" : "概览",
  );
  const [revNumber, selectRevision] = useState<number | undefined>(
    initialRevision,
  );
  const [compareRevision, setCompareRevision] = useState<number>();
  const [recordId, setRecord] = useState(initialOperation);
  const [auditPage, setPage] = useState(1);
  const [actor, setActor] = useState("");
  const [auditAction, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const auditQuery = new URLSearchParams({
    page: String(auditPage),
    page_size: String(defaultTablePageSize),
    actor,
    action: auditAction,
  });
  if (from) auditQuery.set("from", new Date(from).toISOString());
  if (to) auditQuery.set("to", new Date(to).toISOString());
  const audit = useRead<Page<Audit>>(
    client,
    tab === "审计"
      ? root + "/" + encodeURIComponent(d.id) + "/audit?" + auditQuery
      : null,
    tick,
  );
  const {notify, recovered} = useCommunicationNotices();
  useEffect(() => {
    if (audit.busy) return;
    if (audit.error) notify('读取通信审计', audit.error, 'audit'); else recovered('audit');
  }, [audit.busy, audit.error, notify, recovered]);
  const revisions = [...d.revisions].sort((a, b) => b.revision - a.revision);
  const rev = revisions.find((r) => r.revision === revNumber) ?? revisions[0];
  const ops = [...d.operations].reverse();
  const active = ops.find((o) => o.operation_id === d.active_operation_id);
  const op = ops.find((o) => o.operation_id === recordId) ?? active ?? ops[0];
  const entry = catalog.profiles.find(
    (p) =>
      p.profile_id === rev.profile_id &&
      p.direction === d.direction &&
      p.environment === d.environment,
  );
  const test = ops.find(
    (o) =>
      o.kind === "test" &&
      o.revision === rev.revision &&
      o.status === "passed" &&
      o.valid_until &&
      Date.parse(o.valid_until) > Date.now() &&
      o.epoch === d.current_epoch,
  );
  const now = Date.now();
  const invalidMaterial = entry?.bindings.some(
    (b) =>
      b.certificate &&
      (b.certificate.revoked ||
        Date.parse(b.certificate.not_before) > now ||
        Date.parse(b.certificate.not_after) <= now),
  );
  const canExecute = (rev.executable ?? entry?.executor_ready) && !invalidMaterial;
  const executionIssue = invalidMaterial
    ? "绑定证书已撤销或不在有效期内"
    : rev.readiness_error || "节点或材料未就绪";
  const restoreSource = ops.some(
    (o) => o.status === "converged" && o.revision === rev.source_revision,
  );
  const canDiscard =
    revisions.length > 1 &&
    !ops.some((o) => o.revision === rev.revision) &&
    !revisions.some((r) => r.source_revision === rev.revision);
  const missing = !canExecute
    ? executionIssue
    : !test
      ? "需要本版本有效的通过测试"
      : undefined;
  const before = revisions.find(r => r.revision === (compareRevision ?? d.last_converged_revision));
  return (
    <section className="admin-form space-y-4 rounded-lg border p-4">
      <div>
        <h2 className="text-lg font-semibold">{d.name}</h2>
        <p className="text-sm text-muted-foreground">
          {d.environment} · {directions[d.direction]} · {d.description}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => onOpen({ kind: "revision", detail: d, revision: revisions[0] })}>编辑配置</Button>
        <Button variant="outline" onClick={() => { selectRevision(revisions[0].revision); setTab("配置版本"); }}>测试与启用</Button>
        {active && <Button variant="outline" onClick={() => { setRecord(active.operation_id); setTab("测试与发布记录"); }}>处理{label(active.status)}操作</Button>}
      </div>
      <nav aria-label="连接详情" className="flex flex-wrap gap-1 border-b pb-2">
        {tabs.map((t) => (
          <Button
            key={t}
            size="sm"
            variant={t === tab ? "secondary" : "ghost"}
            aria-pressed={t === tab}
            onClick={() => setTab(t)}
          >
            {t}
          </Button>
        ))}
      </nav>
      {tab === "概览" && (
        <>
          <Table
            headers={[
              "期望版本",
              "最近验证一致版本",
              "当前运行状态",
              "控制版本",
            ]}
            rows={[
              [
                version(d.desired_revision),
                version(d.last_converged_revision),
                label(d.status),
                d.control_version,
              ],
            ]}
            empty=""
          />
          <p className="text-sm">
            最新保存版本 {version(revisions[0].revision)}
          </p>
          {(active ?? ops[0]) && <Reports op={active ?? ops[0]} />}
        </>
      )}
      {(tab === "配置版本" || tab === "证书与凭据") && (
        <>
          <Field title="配置版本">
            <SelectControl
              className={selectClass}
              value={rev.revision}
              onValueChange={(e) => selectRevision(Number(e))}
            >
              {revisions.map((r) => (
                <option key={r.revision} value={r.revision}>
                  {version(r.revision)} · {r.profile_id} · {time(r.created_at)}
                </option>
              ))}
            </SelectControl>
          </Field>
          {tab === "证书与凭据" ? (
            <>
              <ProfileView profile={rev.profile} />
              <p className="text-sm text-muted-foreground">
                材料轮换需先完成节点安装，再保存新引用并测试。
              </p>
              <div className="flex gap-2">
                <Button variant="outline" disabled>
                  维护轮换未接入
                </Button>
                <Button variant="outline" disabled>
                  紧急撤销未接入
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm">
                {rev.reason} ·{" "}
                {rev.source_revision
                  ? "复制自 " + version(rev.source_revision)
                  : "直接配置"}{" "}
                · 配置摘要 <code className="break-all">{rev.digest}</code>
              </p>
              <Field title="对比版本"><SelectControl className={selectClass} value={before?.revision ?? ""} onValueChange={value => setCompareRevision(Number(value))}>
                <option value="">空配置</option>{revisions.map(r => <option key={r.revision} value={r.revision}>{version(r.revision)}{r.revision === d.last_converged_revision ? " · 最近一致" : ""}</option>)}
              </SelectControl></Field>
              <Diff before={before?.profile} after={rev.profile} />
              {rev.readiness_error && <p role="status" className="text-sm text-muted-foreground">{rev.readiness_error}</p>}
              <div className="flex flex-wrap gap-3">
                <Action
                  text="编辑草稿"
                  why={rev !== revisions[0] ? "编辑需选择最新版本" : undefined}
                  onClick={() =>
                    onOpen({ kind: "revision", detail: d, revision: rev })
                  }
                />
                <Action
                  text="复制为新草稿"
                  onClick={() =>
                    onOpen({ kind: "copy", detail: d, revision: rev })
                  }
                />
                <Action
                  text="删除草稿"
                  why={canDiscard ? undefined : "唯一草稿或已被引用"}
                  onClick={() =>
                    onOpen({ kind: "discard", detail: d, revision: rev })
                  }
                />
                <Action
                  text="测试连接"
                  why={!canExecute ? executionIssue : undefined}
                  onClick={() =>
                    onOpen({ kind: "test", detail: d, revision: rev })
                  }
                />
                <Action
                  text="启用配置"
                  why={missing || (active ? "先核实原操作" : undefined)}
                  onClick={() =>
                    onOpen({
                      kind: "activate",
                      detail: d,
                      revision: rev,
                      op: test,
                    })
                  }
                />
                <Action
                  text="恢复配置"
                  why={
                    !restoreSource
                      ? "请先复制已验证一致的历史版本"
                      : missing ||
                        (active && !active.can_restore
                          ? "先核清原操作"
                          : undefined)
                  }
                  onClick={() =>
                    onOpen({
                      kind: "restore",
                      detail: d,
                      revision: rev,
                      op: test,
                    })
                  }
                />
              </div>
            </>
          )}
        </>
      )}
      {(tab === "节点状态" || tab === "测试与发布记录") && (
        <>
          {tab === "测试与发布记录" && (
            <Table
              headers={["操作", "版本", "结果", "测试有效至", "操作编号"]}
              rows={ops.map((o) => [
                label(o.kind),
                version(o.revision),
                label(o.status),
                time(o.valid_until),
                <Button
                  variant="link"
                  onClick={() => setRecord(o.operation_id)}
                >
                  {o.operation_id}
                </Button>,
              ])}
              empty="尚无测试或发布记录"
            />
          )}
          {op ? (
            <>
              <Field title="查看操作的逐节点回报">
                <SelectControl
                  className={selectClass}
                  value={op.operation_id}
                  onValueChange={(e) => setRecord(e)}
                >
                  {ops.map((o) => (
                    <option key={o.operation_id} value={o.operation_id}>
                      {label(o.kind)} · {label(o.status)} · {o.operation_id}
                    </option>
                  ))}
                </SelectControl>
              </Field>
              <Reports op={op} />
              {(active?.operation_id === op.operation_id ||
                op.can_reconcile) && (
                <div className="flex gap-3">
                  <Action
                    text="核实结果"
                    why={!op.can_reconcile ? "当前状态无法核实" : undefined}
                    onClick={() =>
                      onOpen({
                        kind: "reconcile",
                        detail: d,
                        revision: revisions.find(
                          (r) => r.revision === op.revision,
                        )!,
                        op,
                      })
                    }
                  />
                  {op.kind !== "test" && (
                    <Action
                      text="继续执行"
                      why={!op.can_resume ? "先核清全部节点结果" : undefined}
                      onClick={() =>
                        onOpen({
                          kind: "resume",
                          detail: d,
                          revision: revisions.find(
                            (r) => r.revision === op.revision,
                          )!,
                          op,
                        })
                      }
                    />
                  )}
                </div>
              )}
            </>
          ) : (
            <Table headers={["节点", "角色", "观察版本", "状态"]} rows={rev.profile.bindings.map(binding => [binding.node_id, label(binding.role), "—", "尚无执行回报"])} empty="尚未配置节点" />
          )}
        </>
      )}
      {tab === "审计" && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <FilterField label="操作人">
              <Input
                value={actor}
                onChange={(e) => {
                  setActor(e.target.value);
                  setPage(1);
                }}
              />
            </FilterField>
            <FilterField label="操作类型">
              <SelectControl
                className={selectClass}
                value={auditAction}
                onValueChange={(e) => {
                  setAction(e);
                  setPage(1);
                }}
              >
                <option value="">全部</option>
                {Object.entries({
                  create: "创建",
                  revision: "草稿",
                  discard: "删除",
                  test: "测试",
                  activate: "启用",
                  restore: "恢复",
                  resume: "续行",
                  reconcile: "核实",
                  check: "节点检查",
                  prepare: "节点准备",
                  "discard-prepared": "清理暂存配置",
                  report: "节点回报",
                  transition: "阶段变化",
                }).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </SelectControl>
            </FilterField>
            <DatePicker label="起始时间" value={from} withTime onChange={value => {
              setFrom(value);
              setPage(1);
            }} />
            <DatePicker label="结束时间" value={to} withTime onChange={value => {
              setTo(value);
              setPage(1);
            }} />
          </div>
          {audit.data ? (
            <>
              <Table
                headers={["时间", "操作人", "动作", "对象", "原因"]}
                rows={audit.data.items.map((a) => [
                  time(a.at),
                  a.actor,
                  label(a.action),
                  a.subject,
                  a.reason,
                ])}
                empty={audit.error ? "" : "没有匹配的审计记录"}
              />
              <Pager
                page={auditPage}
                size={defaultTablePageSize}
                total={audit.data.total}
                onPage={setPage}
              />
            </>
          ) : !audit.error && (
            <DeferredLoading><p>正在读取审计…</p></DeferredLoading>
          )}
        </>
      )}
    </section>
  );
}
