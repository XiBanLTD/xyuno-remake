import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ListPagination } from "@xinyuzhou/admin-ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { useAdmin } from "../../auth/session";
import { adminRequest, rows, str, type Row } from "../../infra/api";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ReportTable } from "../../shared/lists/report-table";
import { useReportSort } from "../../shared/lists/report-sort";

export function FailureEvents({
  filters,
  range,
  period,
  onClose,
}: {
  filters: Record<string, string>;
  range: string;
  period?: Row;
  onClose: () => void;
}) {
  const { token, profile, target } = useAdmin();
  const canOpenAccount =
    target.version === "v1" &&
    ["superadmin", "admin", "dealer"].includes(str(profile.role)) &&
    profile.access !== "review_tickets";
  const [page, setPage] = useState(1),
    [data, setData] = useState<Row>({}),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [retry, setRetry] = useState(0);
  const sort = useReportSort();
  const params = new URLSearchParams({
    view: "failures",
    range: period?.from && period?.to ? "custom" : range,
    error_code: filters.error_code,
    failure_page: String(page),
  });
  if (filters.failure_feature) params.set("feature", filters.failure_feature);
  if (filters.tenant_id) params.set("tenant_id", filters.tenant_id);
  if (period?.from && period?.to) {
    params.set("from", str(period.from));
    params.set("to", str(period.to));
  } else if (range === "custom") {
    params.set("from", filters.from);
    params.set("to", filters.to);
  }
  const key = params.toString();
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    adminRequest(token, "product/dashboard?" + key)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((error) => {
        if (active) setError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, key, retry]);
  const total = Number(data.total || 0);
  return (
    <GuardedDialog
      title="业务异常明细"
      wide
      initialFocus="title"
      onClose={onClose}
    >
      <p className="text-sm">
        错误码：{filters.error_code} · 租户：
        {filters.tenant_id || "当前授权范围"}
      </p>
      <p className="text-sm text-muted-foreground">
        {params.get("from") || range} 至 {params.get("to") || "当前时间"}
      </p>
      <RequestNotification
        message={error}
        onRetry={() => setRetry((v) => v + 1)}
      />
      {loading ? (
        <p role="status">正在读取…</p>
      ) : (
        !error && (
          <ReportTable<Row>
            id="failure-events"
            label="业务异常明细"
            sort={sort}
            rows={rows(data.items)}
            rowKey={(row) => str(row.id)}
            columns={[
              {
                id: "created_at",
                header: "发生时间",
                cell: (r) =>
                  new Date(str(r.created_at)).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    hour12: false,
                  }),
              },
              {
                id: "tenant_id",
                header: "租户",
                cell: (r) => str(r.tenant_id) || "—",
              },
              { id: "feature", header: "功能", cell: (r) => str(r.feature) },
              {
                id: "account_id",
                header: "关联用户",
                cell: (r) =>
                  r.account_id && canOpenAccount ? (
                    <Link
                      to="/$module"
                      params={{ module: "accounts" }}
                      search={{
                        record: str(r.account_id),
                        ...(r.tenant_id ? { tenant_id: str(r.tenant_id) } : {}),
                      }}
                      className="text-primary underline"
                    >
                      {str(r.account_id)}
                    </Link>
                  ) : (
                    str(r.account_id) || "无关联用户"
                  ),
              },
              {
                id: "error_code",
                header: "错误码",
                cell: (r) => str(r.error_code),
              },
            ]}
          />
        )
      )}
      <ListPagination
        page={page}
        pageSize={10}
        total={total}
        loading={loading}
        hasPrevious={page > 1}
        hasNext={page * 10 < total}
        onPageChange={setPage}
        onPrevious={() => setPage(page - 1)}
        onNext={() => setPage(page + 1)}
      />
      <Button variant="outline" onClick={onClose}>
        返回异常统计
      </Button>
    </GuardedDialog>
  );
}
