import { useRevalidatingRead } from "../revalidating-read";
import { useEffect, useState } from "react";
import type { AdminClient } from "./client";

export const root = "/service-connections";
export const directions = {
  "business-to-client": "Admin → Client",
  "client-to-business": "Client → Admin",
};
export type Direction = keyof typeof directions;
export type Profile = {
  environment: string;
  direction: Direction;
  profile_id: string;
  label: string;
  endpoint_refs: string[];
  timeout_profile_ref: string;
  bindings: {
    node_id: string;
    name?: string;
    role: string;
    certificate_ref: string;
    certificate?: {
      issuer: string;
      serial: string;
      fingerprint256: string;
      not_before: string;
      not_after: string;
      revoked: boolean;
    };
    trust_ref: string;
    credential_ref: string;
  }[];
  client_names?: Record<string, string>;
  node_ids?: string[];
  executor_ready?: boolean;
};
export type Binding = Profile["bindings"][number];
export type Catalog = {
  environments: string[];
  profiles: Profile[];
  current_admin?: { node_id: string; bindings: (Binding & { environment: string; direction: Direction })[] } | null;
  nodes?: { node_id: string; environment: string; online: boolean }[];
  assets?: {
    endpoints: { ref: string; environment: string; direction: Direction; label?: string; node_id?: string; address?: string; port?: number; servername?: string }[];
    timeouts: { ref: string; environment: string; direction: Direction }[];
    bindings: (Binding & { environment: string; direction: Direction })[];
  };
};
export type Revision = {
  revision: number;
  profile_id: string;
  profile: Profile;
  digest: string;
  source_revision: number | null;
  created_at: string;
  reason: string;
  executable?: boolean;
  readiness_error?: string | null;
};
export type NodeReport = {
  node_id: string;
  role: string;
  action: string;
  outcome: string | null;
  generation: string | null;
  observed_revision: number | null;
  observed_digest: string | null;
  reported_at: string | null;
  stale: boolean;
};
export type Operation = {
  operation_id: string;
  test_id?: string;
  kind: string;
  revision: number;
  epoch: number;
  version: number;
  can_reconcile: boolean;
  can_resume: boolean;
  can_restore: boolean;
  status: string;
  nodes: NodeReport[];
  valid_until: string | null;
};
export type Summary = {
  id: string;
  name: string;
  description: string;
  environment: string;
  direction: Direction;
  status: string;
  control_version: number;
  desired_revision: number | null;
  last_converged_revision: number | null;
  client_nodes?: { node_id: string; name?: string }[];
  node_count?: number;
  last_actor?: string;
  last_changed_at?: string;
  nearest_expiry?: string | null;
  current_epoch: number;
  active_operation_id: string | null;
};
export type Detail = Summary & {
  revisions: Revision[];
  operations: Operation[];
};
export type Page<T> = {
  items: T[];
  total: number;
  page: number;
  page_size: number;
};
export type Audit = {
  actor: string;
  action: string;
  at: string;
  reason: string;
  subject: string;
};
export type Mutation = {
  kind: string;
  environment: string;
  path: string;
  connection?: string;
  body: Record<string, unknown>;
};
export type Pending = Mutation & { key: string };
export const statuses: Record<string, string> = {
  draft: "已保存草稿",
  checking: "测试中",
  passed: "测试通过",
  failed: "失败",
  preparing: "准备中",
  discarding: "正在清理暂存配置",
  "discard-prepared": "清理暂存配置",
  activating: "激活中",
  verifying: "验证中",
  verification_failed: "已加载／验证失败",
  unknown: "结果待核实",
  partial: "部分生效",
  converged: "已验证一致",
  superseded: "已接续",
  ok: "已确认",
  activation: "发布",
  restoration: "恢复",
  test: "测试",
  activate: "启用",
  restore: "恢复",
  caller: "调用端",
  receiver: "接收端",
  pending: "待回报",
  check: "检查",
  prepare: "准备",
  create: "创建连接",
  revision: "保存草稿",
  discard: "删除草稿",
  report: "节点回报",
  transition: "阶段变化",
  verify: "验证",
  reconcile: "核实",
  resume: "继续执行",
};
export function label(value: string | null | undefined) {
  return value ? (statuses[value] ?? value) : "—";
}
export function version(value: number | null | undefined) {
  return value == null ? "—" : "v" + value;
}
export function time(value: string | null | undefined) {
  return value
    ? new Date(value).toLocaleString("zh-CN", { hour12: false })
    : "—";
}

type ReadClient = Pick<AdminClient, "request">;
const readIdentities = new WeakMap<ReadClient, number>();
let nextReadIdentity = 0;
export function useRead<T>(
  client: ReadClient,
  path: string | null,
  tick: number,
  reuse = false,
): { data?: T; error?: string; busy: boolean } {
  if (!readIdentities.has(client)) readIdentities.set(client, ++nextReadIdentity);
  const snapshot = useRevalidatingRead<T>(reuse && path ? JSON.stringify(['communication-list', readIdentities.get(client), path]) : '', signal => client.request<T>(path!, undefined, signal), [tick]);
  const [state, set] = useState<{
    path: string | null;
    client?: ReadClient;
    tick: number;
    data?: T;
    error?: string;
  }>({ path: null, tick: -1 });
  useEffect(() => {
    if (!path || reuse) return;
    const ctl = new AbortController();
    client
      .request<T>(path, undefined, ctl.signal)
      .then((data) => {
        if (!ctl.signal.aborted) set({ client, path, tick, data });
      })
      .catch((e: Error) => {
        if (!ctl.signal.aborted) set(previous => ({ client, path, tick, error: e.message, data: previous.client === client && previous.path === path && ![401,403].includes((e as {status?:number}).status ?? 0) ? previous.data : undefined }));
      });
    return () => ctl.abort();
  }, [client, path, tick, reuse]);
  const current = state.client === client && state.path === path;
  if (reuse) return { data: snapshot.data, error: snapshot.error?.message, busy: snapshot.loading };
  return { ...(current ? state : {}), busy: !!path && (!current || state.tick !== tick) };
}

export function changeRows(previous: Profile | undefined, next: Profile) {
  const rows = (profile?: Profile): Record<string, string> => {
    if (!profile) return {};
    const fields: Record<string, string> = {
      配置组合: profile.profile_id,
      目标端点: [...profile.endpoint_refs].sort().join("、"),
      超时配置: profile.timeout_profile_ref,
      目标节点: profile.bindings
        .map((b) => b.node_id)
        .sort()
        .join("、"),
    };
    for (const b of profile.bindings) {
      const node = b.node_id + " · " + label(b.role);
      fields[node + " · 证书"] = b.certificate_ref;
      fields[node + " · 信任"] = b.trust_ref;
      fields[node + " · 服务凭据"] = b.credential_ref;
    }
    return fields;
  };
  const before = rows(previous),
    after = rows(next);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => before[key] !== after[key])
    .map((key) => [key, before[key] || "—", after[key] || "—"]);
}
