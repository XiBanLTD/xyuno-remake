import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListToolbar } from "../lists/list-toolbar";

const listNames: Record<string, string> = {
  reviews: "送审作品", publications: "发布作品", creators: "创作者申请",
  tickets: "客服工单", reports: "举报记录", catalog: "商品列表",
  activities: "推广活动", participations: "参与申请", cdk: "兑换码生成",
  earnings: "收益记录", withdrawals: "提现申请",
};

export const operationListName = (module: string) => listNames[module];

const numericColumns = new Set([
  "amount", "primary_reward", "secondary_reward", "price", "revision", "size_summary", "online_ms",
  "unit_price", "input_price", "output_price", "max_charge",
]);
export const isOperationNumber = (column: string) => numericColumns.has(column);

const primaryColumns: Record<string, string> = {
  reviews: "作品", publications: "作品", creators: "申请记录", tickets: "工单主题",
  reports: "举报记录", catalog: "商品", activities: "活动", participations: "参与记录",
  earnings: "收益记录", withdrawals: "提现申请",
};

export const operationPrimaryColumn = (module: string) => primaryColumns[module];

export function OperationsToolbar({ module, options, statuses, changeStatus, search, appliedSearch, changeSearch,
  submitSearch, actions, refresh, columnEditor, busy }: {
  module: string; options?: [string, string][]; statuses: string[]; changeStatus: (value: string) => void;
  search: string; appliedSearch: string; changeSearch: (value: string) => void; submitSearch: (value: string) => void;
  actions?: ReactNode; refresh: () => void; columnEditor?: ReactNode; busy: boolean;
}) {
  const [expanded, setExpanded] = useState(Boolean(appliedSearch));
  const searchable = module === "reviews" || module === "publications";
  return <ListToolbar embedded actions={actions} columnEditor={columnEditor} refresh={refresh} loading={busy}
    below={searchable && expanded && <form id="operation-search" role="search" className="flex flex-wrap items-center gap-2 border-t mt-2 pt-2"
      onSubmit={event => { event.preventDefault(); submitSearch(search); }}>
      <Input aria-label="搜索作品" placeholder="搜索作品" value={search} onChange={event => changeSearch(event.target.value)}
        className="h-8 w-56 min-w-0 max-w-full" />
      <Button size="sm">查询</Button>
      {(search || appliedSearch) && <Button type="button" size="sm" variant="ghost" onClick={() => {
        changeSearch(""); submitSearch("");
      }}>清除</Button>}
    </form>}>
    {options && <div role="group" aria-label="状态" className="flex max-w-full flex-wrap gap-0.5 rounded-lg bg-muted p-1">
        {options.map(([value, text]) => <Button type="button" key={value} aria-pressed={value ? statuses.includes(value) : !statuses.length}
          variant="ghost" size="sm" className="h-7 px-2.5 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
          onClick={() => changeStatus(value)}>{text}</Button>)}
      </div>}
    {searchable && <Button type="button" variant="outline" size="sm" aria-expanded={expanded} aria-controls="operation-search"
          onClick={() => setExpanded(!expanded)}>{expanded ? "收起搜索" : appliedSearch ? "搜索 · 1" : "搜索"}</Button>}
  </ListToolbar>;
}
