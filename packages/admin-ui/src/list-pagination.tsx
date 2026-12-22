import { type ReactNode } from "react";
import { SelectControl } from "./select-control";
import { PagePicker } from "./page-picker";
import { Button } from "@/components/ui/button";

const defaultSizes = [10, 20, 30, 40, 50];
export type ListPaginationProps = {
  page: number | undefined;
  pageSize: number;
  onPageSizeChange?: (size: number) => void;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onPageChange?: (page: number) => void;
  lastVisitedPage?: number;
  onNext: () => void;
  onFirst?: () => void;
  total?: number;
  count?: number;
  loading?: boolean;
  summary?: ReactNode;
  sizes?: readonly number[];
  totalLabel?: string;
  lastAvailable?: number;
  /** `total` is a cap, not an exact count: shown as "N+" and no total page count is derived. */
  totalCapped?: boolean;
};

export function ListPagination({ page, pageSize, onPageSizeChange, hasPrevious, hasNext, onPrevious,
  onNext, onFirst, onPageChange, lastVisitedPage, total, count, loading, summary, sizes = defaultSizes, totalLabel = "共", lastAvailable, totalCapped }: ListPaginationProps) {
  const options = sizes.includes(pageSize) ? sizes : [...sizes, pageSize].sort((a, b) => a - b);
  // A complete first page is also an exact count for APIs without a total field.
  const knownTotal = total ?? (!loading && page === 1 && !hasNext ? count : undefined);
  return <nav aria-label="分页" className="@container min-w-0 text-sm">
    <div className="grid items-center gap-x-3 gap-y-2 @3xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <span className="min-w-0 text-start text-muted-foreground empty:hidden" aria-live="polite">
        {knownTotal !== undefined ? `${totalLabel} ${totalCapped ? `${knownTotal.toLocaleString("zh-CN")}+` : knownTotal} 条` : count !== undefined && `本页 ${count} 条`}
        {summary && <>{(knownTotal !== undefined || count !== undefined) && " · "}{summary}</>}
      </span>
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 @3xl:col-start-2 @3xl:row-start-1">
        <label className="flex items-center gap-2">每页条数
          <SelectControl className="h-8 rounded-md border bg-background px-2 text-sm" value={pageSize} disabled={loading || !onPageSizeChange}
            onValueChange={event => onPageSizeChange?.(Number(event))}>
            {options.map(size => <option key={size} value={size}>{size}</option>)}
          </SelectControl>
        </label>
        {page !== undefined && onPageChange ? <PagePicker page={page} disabled={loading}
          totalPages={knownTotal === undefined || totalCapped ? undefined : Math.max(1, Math.ceil(knownTotal / pageSize))}
          lastAvailable={lastVisitedPage === undefined ? lastAvailable : Math.max(lastVisitedPage, page + Number(hasNext))}
          onChange={target => lastVisitedPage !== undefined && target === page + 1 && hasNext ? onNext() : onPageChange(target)} />
          : <span aria-live="polite" className="tabular-nums">{page === undefined ? "游标定位页" : `第 ${page} 页`}</span>}
        {onFirst && (page === undefined || page > 1) && <Button type="button" size="sm" variant="ghost" onClick={onFirst}>返回首页</Button>}
        <div className="inline-flex shrink-0 items-center gap-3">
        <Button type="button" size="sm" variant="outline" disabled={loading || !hasPrevious} onClick={onPrevious}>上一页</Button>
        <Button type="button" size="sm" variant="outline" disabled={loading || !hasNext} onClick={onNext}>下一页</Button>
        </div>
      </div>
    </div>
  </nav>;
}
