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
  onNext: () => void;
  onFirst?: () => void;
  total?: number;
  count?: number;
  loading?: boolean;
  summary?: ReactNode;
  sizes?: readonly number[];
};

export function ListPagination({ page, pageSize, onPageSizeChange, hasPrevious, hasNext, onPrevious,
  onNext, onFirst, total, count, loading, summary, sizes = defaultSizes }: PaginationProps) {
  const options = sizes.includes(pageSize) ? sizes : [...sizes, pageSize].sort((a, b) => a - b);
  // A complete first page is also an exact count for APIs without a total field.
  const knownTotal = total ?? (!loading && page === 1 && !hasNext ? count : undefined);
  return <nav aria-label="分页" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 text-sm">
    <span className="text-muted-foreground" aria-live="polite">
      {knownTotal !== undefined ? `共 ${knownTotal} 条` : count !== undefined && `本页 ${count} 条`}
      {summary && <> · {summary}</>}
    </span>
    <div className="ms-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      <label className="flex items-center gap-2">每页条数
        <select className="h-8 rounded-md border bg-background px-2 text-sm" value={pageSize}
          onChange={event => onPageSizeChange(Number(event.target.value))}>
          {options.map(size => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <span aria-live="polite" className="whitespace-nowrap tabular-nums">{page === undefined ? "游标定位页" :
        knownTotal === undefined ? `第 ${page} 页` : `第 ${page} / ${Math.max(1, Math.ceil(knownTotal / pageSize))} 页`}</span>
      {onFirst && (page === undefined || page > 1) && <Button type="button" size="sm" variant="ghost" onClick={onFirst}>返回首页</Button>}
      <Button type="button" size="sm" variant="outline" disabled={loading || !hasPrevious} onClick={onPrevious}>上一页</Button>
      <Button type="button" size="sm" variant="outline" disabled={loading || !hasNext} onClick={onNext}>下一页</Button>
    </div>
  </nav>;
}

export function useListPaging(scope: string, initialSize = 25) {
  const [pageSize, changeSize] = useState(initialSize);
  const [history, setHistory] = useState({ scope, cursors: [""] });
  const cursors = history.scope === scope ? history.cursors : [""];
  if (history.scope !== scope) setHistory({ scope, cursors });
  const first = () => setHistory({ scope, cursors: [""] });
  return { page: cursors.length, pageSize, cursor: cursors[cursors.length - 1], hasPrevious: cursors.length > 1,
    previous: () => setHistory({ scope, cursors: cursors.slice(0, -1) }),
    next: (cursor: string) => setHistory({ scope, cursors: [...cursors, cursor] }),
    setPageSize: (size: number) => { changeSize(size); first(); }, first };
}

export function useUrlListPaging(scope: string, query: Record<string, string>,
  setQuery: (patch: Record<string, string | undefined>) => void, initialSize = 25) {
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
    previous: () => setQuery({ cursor: cursors[index - 1] || undefined, record: undefined }),
    next: (nextCursor: string) => {
      const preceding = index < 0 ? [cursor] : cursors.slice(0, index + 1);
      setHistory({ key, cursors: [...preceding, nextCursor] });
      setQuery({ cursor: nextCursor, record: undefined });
    },
    setPageSize: (size: number) => setQuery({ limit: String(size), cursor: undefined, record: undefined }), first };
}
