import { useState } from "react";
import { UserReference } from "../accounts/user-reference";

import { ListPagination } from "@xinyuzhou/admin-ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { useAdmin } from "../../auth/session";
import { apiPath, rows, str, type Row } from "../../infra/api";
import { useResourceRead } from "../../infra/resource";
import { ListReadState, ListState } from "../../shared/lists/list-layout";
import { DetailFields, DetailField } from "../../shared/detail-fields";
import { ReportTable } from "../../shared/lists/report-table";
import { useReportSort } from "../../shared/lists/report-sort";

function displayRange(value: string) {
  const match = /^([0-9]+)(h|d)$/.exec(value);
  return match
    ? `最近 ${match[1]} ${match[2] === "h" ? "小时" : "天"}`
    : "所选时间范围";
}

function displayBoundary(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : date.toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
}

type FailureEventsProps = {
  filters: Record<string, string>;
  range: string;
  period?: Row;
  onClose: () => void;
  onPageChange?: (page: number) => void;
};
export function FailureEvents(props: FailureEventsProps) {
  const {target} = useAdmin();
  const {failure_page: _page, ...conditions} = props.filters;
  const condition = JSON.stringify([target.id, conditions, props.range, props.filters.failure_from ? undefined : props.period]);
  return <FailureEventsContent key={condition} {...props} />;
}
function FailureEventsContent({
  filters,
  range,
  period,
  onClose,
  onPageChange,
}: {
  filters: Record<string, string>;
  range: string;
  period?: Row;
  onClose: () => void;
  onPageChange?: (page: number) => void;
}) {
  const { profile, target } = useAdmin();
  const [accountSelection, setAccountSelection] = useState<{row: Row; page: number}>();
  const canOpenAccount =
    target.version === "v1" &&
    ["superadmin", "admin", "dealer"].includes(str(profile.role)) &&
    profile.access !== "review_tickets";
  const [localPage, setLocalPage] = useState(() => Math.max(1, Number.parseInt(filters.failure_page || "1", 10) || 1));
  const page = onPageChange ? Math.max(1, Number.parseInt(filters.failure_page || "1", 10) || 1) : localPage;
  const account = accountSelection?.page === page ? accountSelection.row : undefined;
  const setAccount = (row?: Row) => setAccountSelection(row ? {row, page} : undefined);
  const setPage = (next: number) => { setAccount(undefined); return onPageChange ? onPageChange(next) : setLocalPage(next); };
  period = filters.failure_from && filters.failure_to ? {from: filters.failure_from, to: filters.failure_to} : period;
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
  const {
    data,
    error,
    loading: reading,
    refresh,
  } = useResourceRead(apiPath("product/dashboard", key));
  const total = data?.total == null ? undefined : Number(data.total);
  return (
    <GuardedDialog
      title="业务异常明细"
      wide
      initialFocus="title"
      onClose={onClose}
      showCloseButton={false}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {(!data || total === undefined) && page > 1 && !reading && (
            <Button variant="outline" onClick={() => setPage(page - 1)}>
              返回上页
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            返回异常统计
          </Button>
        </div>
      }
    >
      <DetailFields>
        <DetailField label="错误码">{filters.error_code}</DetailField>
        <DetailField label="租户">
          {filters.tenant_id || "当前授权范围"}
        </DetailField>
        <DetailField label="时间范围">
          {params.get("from") && params.get("to") ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="whitespace-nowrap">北京时间</span>
              <span className="whitespace-nowrap">
                {displayBoundary(params.get("from")!)}
              </span>
              <span className="whitespace-nowrap">
                至 {displayBoundary(params.get("to")!)}
              </span>
            </div>
          ) : (
            displayRange(range)
          )}
        </DetailField>
      </DetailFields>
      <ListReadState
        compact
        label="业务异常明细"
        loading={reading}
        error={reading ? "" : error}
        retained={!!data}
        retry={refresh}
      />
      {data && (
        <ReportTable<Row>
          id="failure-events"
          label="业务异常明细"
          sort={sort}
          rows={rows(data.items)}
          empty={<ListState compact title="所选条件下暂无匹配的业务异常" />}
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
            { id: "source", header: "事件来源", cell: (r) => str(r.source) || "—" },
            { id: "feature", header: "功能", cell: (r) => str(r.feature) },
            {
              id: "account_id",
              header: "关联用户",
              cell: (r) =>
                <div className="grid gap-1"><UserReference id={str(r.account_id)} tenantId={str(r.tenant_id)} canOpen={canOpenAccount && !!str(r.tenant_id)} />{canOpenAccount && !!str(r.account_id) && !!str(r.tenant_id) && <Button variant="outline" size="sm" onClick={() => setAccount(r)}>读取当前账号状态</Button>}</div>,
            },
            {
              id: "error_code",
              header: "错误码",
              cell: (r) => str(r.error_code),
            },
          ]}
        />
      )}
      {account && <FailureAccountStatus account={account} onClose={() => setAccount(undefined)} />}
      {data && total !== undefined ? (
        <ListPagination
          page={page}
          pageSize={10}
          total={total}
          loading={reading}
          hasPrevious={page > 1}
          hasNext={page * 10 < total}
          onPageChange={setPage}
          onPrevious={() => setPage(page - 1)}
          onNext={() => setPage(page + 1)}
        />
      ) : null}
    </GuardedDialog>
  );
}

export function FailureAccountStatus({account, onClose}: {account: Row; onClose: () => void}) {
  const id = str(account.account_id), tenant = str(account.tenant_id);
  const read = useResourceRead(id && tenant ? apiPath("product/accounts/" + encodeURIComponent(id), { tenant_id: tenant }) : "");
  const matches = read.data && str(read.data.id) === id && str(read.data.tenant_id) === tenant;
  const status = matches ? str(read.data?.product_status) : "";
  return <section aria-label="当前账号状态" className="grid gap-2 rounded-lg border p-3">
    <p>当前账号状态：{read.loading ? "正在读取…" : read.error ? "读取失败" : !matches ? "账号或租户不匹配，无法显示" : ({active:"正常", suspended:"已停用", deactivated:"已注销"}[status] || "未知")}</p>
    <p className="text-sm text-muted-foreground">账号状态来自当前账号档案；业务异常不代表用户违规。</p>
    <div className="flex gap-2"><Button variant="outline" onClick={read.refresh}>重新读取</Button><Button variant="outline" onClick={onClose}>关闭状态</Button></div>
  </section>;
}
