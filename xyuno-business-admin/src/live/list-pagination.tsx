import { SelectControl } from '@xinyuzhou/admin-ui'
import { PagePicker, defaultTablePageSize } from "@xinyuzhou/admin-ui";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

const defaultSizes = [10, 20, 30, 40, 50];
type PaginationProps = {
  page: number | undefined;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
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
};

export function ListPagination({ page, pageSize, onPageSizeChange, hasPrevious, hasNext, onPrevious,
  onNext, onFirst, onPageChange, lastVisitedPage, total, count, loading, summary, sizes = defaultSizes }: PaginationProps) {
  const options = sizes.includes(pageSize) ? sizes : [...sizes, pageSize].sort((a, b) => a - b);
  // A complete first page is also an exact count for APIs without a total field.
  const knownTotal = total ?? (!loading && page === 1 && !hasNext ? count : undefined);
  return <nav aria-label="分页" className="@container min-w-0 text-sm">
    <div className="grid items-center gap-x-3 gap-y-2 @3xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <span className="min-w-0 text-start text-muted-foreground empty:hidden" aria-live="polite">
        {knownTotal !== undefined ? `共 ${knownTotal} 条` : count !== undefined && `本页 ${count} 条`}
        {summary && <> · {summary}</>}
      </span>
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 @3xl:col-start-2 @3xl:row-start-1">
        <label className="flex items-center gap-2">每页条数
          <SelectControl className="h-8 rounded-md border bg-background px-2 text-sm" value={pageSize}
            onValueChange={event => onPageSizeChange(Number(event))}>
            {options.map(size => <option key={size} value={size}>{size}</option>)}
          </SelectControl>
        </label>
        {page !== undefined && onPageChange ? <PagePicker page={page} disabled={loading}
          totalPages={knownTotal === undefined ? undefined : Math.max(1, Math.ceil(knownTotal / pageSize))}
          lastAvailable={lastVisitedPage === undefined ? undefined : Math.max(lastVisitedPage, page + Number(hasNext))}
          onChange={target => lastVisitedPage !== undefined && target === page + 1 && hasNext ? onNext() : onPageChange(target)} />
          : <span aria-live="polite" className="tabular-nums">{page === undefined ? "游标定位页" : `第 ${page} 页`}</span>}
        {onFirst && (page === undefined || page > 1) && <Button type="button" size="sm" variant="ghost" onClick={onFirst}>返回首页</Button>}
        <Button type="button" size="sm" variant="outline" disabled={loading || !hasPrevious} onClick={onPrevious}>上一页</Button>
        <Button type="button" size="sm" variant="outline" disabled={loading || !hasNext} onClick={onNext}>下一页</Button>
      </div>
    </div>
  </nav>;
}

export function useListPaging(scope: string, initialSize = defaultTablePageSize) {
  const [pageSize, changeSize] = useState(initialSize);
  const initial = { scope, cursors: [""], index: 0 };
  const [history, setHistory] = useState(initial);
  const current = history.scope === scope ? history : initial;
  if (current !== history) setHistory(current);
  const { cursors, index } = current;
  const first = () => setHistory(initial);
  return { page: index + 1, pageSize, cursor: cursors[index], hasPrevious: index > 0,
    lastVisitedPage: cursors.length,
    goToPage: (page: number) => { if (page >= 1 && page <= cursors.length) setHistory({...current,index:page - 1}); },
    previous: () => setHistory({...current,index:index - 1}),
    next: (cursor: string) => setHistory({scope, index:index + 1, cursors:cursors[index + 1] === cursor
      ? cursors : [...cursors.slice(0,index + 1),cursor]}),
    setPageSize: (size: number) => { changeSize(size); first(); }, first };
}

export function useUrlListPaging(scope: string, query: Record<string, string>,
  setQuery: (patch: Record<string, string | undefined>) => void, initialSize = defaultTablePageSize) {
  const requestedSize = Number(query.limit);
  const pageSize = Number.isInteger(requestedSize) && requestedSize >= 1 && requestedSize <= 100 ? requestedSize : initialSize;
  const cursor = query.cursor || "";
  const key = JSON.stringify([scope, pageSize]);
  const [history, setHistory] = useState({ key, cursors: [cursor] });
  const cursors = history.key === key ? history.cursors : [cursor];
  if (history.key !== key) setHistory({ key, cursors });
  const index = cursors.indexOf(cursor);
  const first = () => setQuery({ cursor: undefined, record: undefined });
  const page = !cursor ? 1 : index >= 0 && cursors[0] === "" ? index + 1 : undefined;
  return { page, pageSize, cursor, hasPrevious: index > 0,
    lastVisitedPage: cursors.length,
    goToPage: (target: number) => {
      if (page !== undefined && target >= 1 && target <= cursors.length)
        setQuery({cursor:cursors[target - 1] || undefined, record:undefined});
    },
    previous: () => setQuery({ cursor: cursors[index - 1] || undefined, record: undefined }),
    next: (nextCursor: string) => {
      const preceding = index < 0 ? [cursor] : cursors.slice(0, index + 1);
      if (index < 0 || cursors[index + 1] !== nextCursor) setHistory({ key, cursors: [...preceding, nextCursor] });
      setQuery({ cursor: nextCursor, record: undefined });
    },
    setPageSize: (size: number) => setQuery({ limit: String(size), cursor: undefined, record: undefined }), first };
}
