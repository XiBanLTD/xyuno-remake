import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  changeRows,
  label,
  time,
  version,
  type Profile,
  type Operation,
} from "./model";

export function Table({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: ReactNode[][];
  empty: string;
}) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted text-muted-foreground">
          <tr>
            {headers.map((h) => (
              <th scope="col" key={h} className="px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t">
              {row.map((v, j) => (
                <td key={j} className="px-3 py-2 align-top break-words">
                  {v ?? "—"}
                </td>
              ))}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td
                className="px-3 py-6 text-muted-foreground"
                colSpan={headers.length}
              >
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
export function Pager({
  page,
  total,
  size,
  onPage,
}: {
  page: number;
  total: number;
  size: number;
  onPage: (n: number) => void;
}) {
  return (
    <div className="flex items-center justify-end gap-3 text-sm">
      <span>
        共 {total} 条 · 第 {page} 页
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        上一页
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={page * size >= total}
        onClick={() => onPage(page + 1)}
      >
        下一页
      </Button>
    </div>
  );
}
export function Diff({ before, after }: { before?: Profile; after: Profile }) {
  return (
    <Table
      headers={["字段", "原值", "新值"]}
      rows={changeRows(before, after)}
      empty="配置引用一致"
    />
  );
}
export function certificateStatus(certificate: Profile["bindings"][number]["certificate"]) {
  if (!certificate) return "未登记";
  if (certificate.revoked) return "已撤销";
  const now = Date.now();
  if (Date.parse(certificate.not_before) > now) return "尚未生效";
  const remaining = Math.ceil((Date.parse(certificate.not_after) - now) / 86400000);
  return remaining <= 0 ? "已过期" : remaining <= 7 ? `紧迫：${remaining} 天后到期` : remaining <= 30 ? `${remaining} 天后到期` : "有效";
}
export function ProfileView({ profile }: { profile: Profile }) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        目标端点　{profile.endpoint_refs.join("、")}　·　超时配置
        {profile.timeout_profile_ref}
      </p>
      <Table
        headers={["节点", "角色", "证书引用", "信任引用", "凭据引用"]}
        rows={profile.bindings.map((b) => [
          b.node_id,
          label(b.role),
          b.certificate_ref,
          b.trust_ref,
          b.credential_ref,
        ])}
        empty="尚未登记材料绑定"
      />
      <Table
        headers={[
          "证书",
          "签发方",
          "序列号",
          "SHA-256 指纹",
          "有效期",
          "撤销状态",
        ]}
        rows={profile.bindings.map((b) => [
          b.certificate_ref,
          b.certificate?.issuer,
          b.certificate?.serial,
          b.certificate?.fingerprint256,
          b.certificate
            ? time(b.certificate.not_before) +
              " 至 " +
              time(b.certificate.not_after)
            : "未登记",
          certificateStatus(b.certificate),
        ])}
        empty="尚无公开证书信息"
      />
    </div>
  );
}
export function Reports({ op }: { op: Operation }) {
  return (
    <Table
      headers={[
        "节点",
        "角色",
        "指令",
        "回报结果",
        "观察版本",
        "观察时间",
        "执行代数",
      ]}
      rows={op.nodes.map((n) => [
        n.node_id,
        label(n.role),
        label(n.action),
        n.stale ? "状态陈旧 · " + label(n.outcome) : label(n.outcome),
        <span title={n.observed_digest ?? undefined}>
          {version(n.observed_revision)}
        </span>,
        time(n.reported_at),
        n.generation,
      ])}
      empty="尚无节点记录"
    />
  );
}
export const selectClass =
  "w-full min-w-0 min-h-9 rounded-md border border-input bg-background px-2 text-sm";
export function Field({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <label className="admin-form-field">
      <span className="font-medium">{title}</span>
      <span className="admin-form-control grid gap-1.5">{children}</span>
    </label>
  );
}
