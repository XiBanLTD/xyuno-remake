import { Button } from "@/components/ui/button";

type ListPaginationProps = {
  page: number;
  pageSize: number;
  total?: number;
  totalLabel?: string;
  hasNext: boolean;
  busy?: boolean;
  onPageSize: (size: number) => void;
  first?: () => void;
  previous: () => void;
  next: () => void;
  summary?: string;
};

export function ListPagination({
  page, pageSize, total, totalLabel = "共", hasNext, busy,
  onPageSize, first, previous, next, summary,
}: ListPaginationProps) {
  return <nav aria-label="分页" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 text-sm">
    <p className="text-muted-foreground">
      {total !== undefined && `${totalLabel} ${total.toLocaleString()} 条`}
      {total !== undefined && summary && " · "}{summary}
    </p>
    <div className="ms-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      <label className="flex items-center gap-2">每页条数
        <select className="h-8 rounded-md border bg-background px-2" value={pageSize}
          onChange={event => onPageSize(Number(event.target.value))}>
          {[10, 20, 30, 40, 50].map(size => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <span aria-live="polite" className="whitespace-nowrap tabular-nums">第 {page}
        {total !== undefined && ` / ${Math.max(1, Math.ceil(total / pageSize))}`} 页</span>
      {first && page > 1 && <Button variant="ghost" size="sm" onClick={first}>返回首页</Button>}
      <Button variant="outline" size="sm" disabled={busy || page <= 1} onClick={previous}>上一页</Button>
      <Button variant="outline" size="sm" disabled={busy || !hasNext} onClick={next}>下一页</Button>
    </div>
  </nav>;
}
