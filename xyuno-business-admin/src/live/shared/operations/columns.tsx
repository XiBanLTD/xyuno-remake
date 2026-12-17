import { UserReference } from "../../domains/accounts/user-reference";
import { ReportIdentities } from "./report-identities";
import { AccountSourceBadge } from '../../domains/accounts/source';
import { operationStatusTone } from './status-tone';
import { Badge } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TableText } from "@/components/ui/table";
import { Link } from "@tanstack/react-router";
import { type DataColumn } from "@xinyuzhou/admin-ui";
import { legacyOperationAmounts } from "../../compat/v0/shared-operations";
import { accountFacets } from "../../domains/accounts/config";
import { customerFieldCell,customerSelectionColumn } from "../../domains/accounts/list-columns";
import { LinkedWorkOrder,workflowSources } from "../../domains/content/controller";
import { contentSizeColumns } from "../../domains/content/list-columns";
import { InviteCopy } from "../../domains/invitations/details";
import { inviteStatusName, inviteStatusTone } from "../../domains/invitations/invite-content";
import { str,type Row } from "../../infra/api";
import { display,label,title } from "../display";
import { ContentSize,formatBytes } from "../metrics/content-size";
import { MetricHelp,MetricLabel } from "../metrics/metric-help";
import { operationDefinitions } from "./config";
import type { OperationsState } from "./controller";
import { isOperationNumber,operationPrimaryColumn } from "./list";

export function operationColumns(state: OperationsState) {
  const { module, query, setQuery, legacy, rowActions, ticketCommand, ensureTicket, setEditAccount, selected, setSelected, isInviteList, status, hasStatusFilter, statusField, selectedStatuses, selectedVisibilities, changeFilter, sortableFields, facetOptions, items, busy, open, act, operationName, primaryLinkClass, actions, statusOptions } = state;
  const tableColumns: DataColumn<Row>[] = [];
  if (module === "accounts") tableColumns.push(customerSelectionColumn(state));
  tableColumns.push({
    id: "name", sortable: Object.hasOwn(sortableFields,"name"), header: isInviteList ? "邀请码" : module === "accounts" ? "账号" : operationPrimaryColumn(module) || "名称",
    headerClassName: module === "accounts" ? "w-44" : operationName ? "min-w-40" : undefined,
    cellClassName: operationName ? "min-w-40" : undefined,
    cell: row => {
      if (!legacy && module === "reports") return <ReportIdentities row={row} />;
      const name = <TableText interactive className={module === "accounts" ? "max-w-40" : undefined}>{title(row) || "详情"}</TableText>;
      if (module !== "tickets" && workflowSources[module] && row.work_order_id && row.can_open_work_order !== false) return <Button variant="link" className={primaryLinkClass} asChild>
        <Link to="/$module" params={{ module: "work-orders" }} search={{ source: workflowSources[module], record: str(row.work_order_id) }}>{name}</Link>
      </Button>;
      return <Button variant="link" className={primaryLinkClass} disabled={ticketCommand.locked}
        aria-label={legacy && module === "accounts" ? title(row) : undefined} onClick={() => open(row)}>{name}{legacy && module === "accounts" && <span className="block text-xs text-muted-foreground">{str(row.id)}</span>}{module === "accounts"&&<AccountSourceBadge row={row}/>}</Button>;
    },
  });
  for (const field of new Set([...(operationDefinitions[module]?.columns || []), ...(legacy && module === "accounts" ? ["created_at"] : [])])) {
    if (legacy && (field === "size_summary" || module === "accounts" && ["is_beta", "used_data_bytes"].includes(field))) continue;
    if (["reviews","publications"].includes(module) && field === "size_summary") {
      tableColumns.push(...contentSizeColumns(legacy));
      continue;
    }
    if (field === "used_data_bytes") {
      const label = "已用数据大小";
      tableColumns.push({
        id: field, label, header: label, sortable: Object.hasOwn(sortableFields,field),
        headerAccessory: <MetricHelp label={label} />,
        align: "end",
        cell: row => row[field] == null ? "待统计" : <span title={String(row[field]) + " 字节"}>{formatBytes(row[field])}</span>,
      });
      continue;
    }
    const accountFacet = !legacy && module === "accounts" && accountFacets[field];
    const filter = facetOptions[field] ? {
      options:facetOptions[field], values:query["filter_"+field]?.split(",") ?? [],
      onChange:(values:string[]) => setQuery({["filter_"+field]:values.join(",") || undefined,cursor:undefined,record:undefined}),
    } : isInviteList && field === "state" ? {
      options: statusOptions[module].filter(([key]) => key), values: status.split(",").filter(Boolean),
      onChange: (values:string[]) => setQuery({status:values.join(",") || undefined,cursor:undefined,record:undefined}),
    } : accountFacet ? {
      options: accountFacet[1], values: query[accountFacet[0]]?.split(",").filter(Boolean) ?? [],
      onChange: (values:string[]) => setQuery({[accountFacet[0]]:values.join(",") || undefined, cursor:undefined,record:undefined}),
    } : hasStatusFilter && field === statusField ? {
      options: statusOptions[module].filter(([value]) => value), values: selectedStatuses,
      onChange: (next: string[]) => changeFilter("statuses", next),
    } : !legacy && module === "reviews" && field === "requested_visibility" ? {
      options: [["public", "公开"], ["unlisted", "链接可见"]] as const, values: selectedVisibilities,
      onChange: (next: string[]) => changeFilter("visibilities", next),
    } : undefined;
    const numeric = isOperationNumber(field);
    const fieldLabel = legacy && module === "accounts" && field === "created_at" ? "注册时间" : legacy && module === "accounts" && field === "id" ? "账号 ID" : legacy && legacyOperationAmounts.has(field) ? label(field).replace("（积分）", "") + "（旧单位）" : field === "size_summary" ? "内容大小" : field === "online_ms" ? "累计在线"
      : field === "is_beta" ? "内测资格" : module === "accounts" && field === "product_status" ? "停用账号" : label(field);
    tableColumns.push({
      id: field, label: fieldLabel, filter,
      defaultWidth: field === "last_active_at" ? 176 : field === "online_ms" ? 128 : undefined,
      sortable: !filter && Object.hasOwn(sortableFields,field),
      header: field === "size_summary" ? <MetricLabel label={fieldLabel} /> : fieldLabel,
      headerAccessory: field === "online_ms" ? <MetricHelp label={fieldLabel} /> : undefined,
      align: numeric ? "end" : "start",
      cell: row => {
        if (field === "size_summary") return <ContentSize value={row[field]} />;
        if (module === "accounts") {
          const customerCell = customerFieldCell(field, row, act);
          if (customerCell !== undefined) return customerCell;
        }
        if (!legacy && field === "account_id" && ["earnings","withdrawals","participations"].includes(module)) return <UserReference id={str(row.account_id)} tenantId={str(row.tenant_id)} canOpen backLabel={({earnings:"收益结算",withdrawals:"沙箱提现",participations:"参与审核"} as Record<string,string>)[module]} />;
        if (isInviteList && field === "state") return <Badge tone={inviteStatusTone(row)}>{inviteStatusName(row)}</Badge>;
        if (field === "status" || field === "review_status") {
          const text = display(row[field], field);
          const option = statusOptions[module]?.find(([key]) => key && key === row[field]);
          return <Badge tone={operationStatusTone(row[field])}>{text === str(row[field]) && option ? option[1] : text}</Badge>;
        }
        if ((field === "enabled" || field === "is_read") && typeof row[field] === "boolean") {
          const labels = field === "enabled" ? ["已停用", "已启用"] : ["未读", "已读"];
          return <Badge tone={row[field] ? "success" : field === "is_read" ? "warning" : "neutral"}>{labels[Number(row[field])]}</Badge>;
        }
        return legacy && legacyOperationAmounts.has(field) ? str(row[field]) || "—" : facetOptions[field]?.find(([value])=>value===str(row[field]))?.[1] ?? display(row[field], field);
      },
    });
  }
  tableColumns.push({
    id: "actions", fixed: true, header: "操作",
    cell: row => <div className="inline-flex items-center gap-3">
        <LinkedWorkOrder module={module} row={row} ensureTicket={ensureTicket} locked={ticketCommand.locked} />
        {workflowSources[module] && <Button size="sm" variant="outline" onClick={() => open(row)}>{module === "reviews" ? "查看快照" : module === "tickets" ? "查看对话" : "查看详情"}</Button>}
        {module === "registration-invites" && <InviteCopy row={row} disabled={row.state !== "active" || !!row.used_by} />}
        {module === "accounts" && !legacy ? <>
          <Button size="sm" variant="link" className="px-0" disabled={row.product_status === "deactivated"} onClick={() => setEditAccount(str(row.id))}>编辑</Button>
          <Button size="sm" variant="link" className="px-0 text-destructive" onClick={() => act("删除客户账号", row)}>删除</Button>
        </> : module === "registration-invites" ? <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="sm" variant="outline" aria-label={title(row) + "的操作"}>操作</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => open(row)}>查看详情</DropdownMenuItem>
            {actions(module, row).map(({ label: action, enabled }) => <DropdownMenuItem key={action} disabled={!enabled}
              variant={action === "停用账号" || action === "删除邀请码" ? "destructive" : "default"}
              onSelect={() => act(action, row)}>{action}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu> : rowActions(row).map(({ label: action, enabled }) => (
          <Button
            key={action}
            disabled={!enabled}
            size="sm"
            variant="outline"
            onClick={() => act(action, row)}
          >
            {action}
          </Button>
        ))}
      </div>,
  });

  return tableColumns;
}
