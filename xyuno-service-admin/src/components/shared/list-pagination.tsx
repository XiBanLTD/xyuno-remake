import { SelectControl } from '@xinyuzhou/admin-ui'
import { PagePicker } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";

type ListPaginationProps = {
  page: number;
  onPageChange: (page: number) => void;
  lastVisitedPage?: number;
  maxPage?: number;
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
  onPageSize, onPageChange, lastVisitedPage, maxPage, first, previous, next, summary,
}: ListPaginationProps) {
  return <nav aria-label="分页" className="@container min-w-0 text-sm">
    <div className="grid items-center gap-x-3 gap-y-2 @3xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <p className="min-w-0 text-start text-muted-foreground empty:hidden">
        {total !== undefined && `${totalLabel} ${total.toLocaleString()} 条`}
        {total !== undefined && summary && " · "}{summary}
      </p>
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 @3xl:col-start-2 @3xl:row-start-1">
        <label className="flex items-center gap-2">每页条数
          <SelectControl className="h-8 rounded-md border bg-background px-2" value={pageSize}
            onValueChange={event => onPageSize(Number(event))}>
            {[10, 20, 30, 40, 50].map(size => <option key={size} value={size}>{size}</option>)}
          </SelectControl>
        </label>
        <PagePicker page={page} disabled={busy} totalPages={total === undefined ? undefined : Math.max(1,Math.ceil(total / pageSize))}
          lastAvailable={lastVisitedPage !== undefined ? Math.max(lastVisitedPage,page + Number(hasNext))
            : maxPage === undefined ? undefined : Math.min(maxPage, total === undefined ? maxPage : Math.max(1,Math.ceil(total / pageSize)))}
          onChange={target => lastVisitedPage !== undefined && target === page + 1 && hasNext ? next() : onPageChange(target)} />
        {first && page > 1 && <Button variant="ghost" size="sm" onClick={first}>返回首页</Button>}
        <Button variant="outline" size="sm" disabled={busy || page <= 1} onClick={previous}>上一页</Button>
        <Button variant="outline" size="sm" disabled={busy || !hasNext} onClick={next}>下一页</Button>
      </div>
    </div>
  </nav>;
}
