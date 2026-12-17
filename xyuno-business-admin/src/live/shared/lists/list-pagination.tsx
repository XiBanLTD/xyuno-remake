import { defaultTablePageSize, type TableSort } from "@xinyuzhou/admin-ui";
import { useState } from "react";
export { ListPagination } from "@xinyuzhou/admin-ui";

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

/**
 * Page-number paging kept in the URL. Keys are configurable so several lists can share one route.
 * Filter changes should merge `reset` into the same patch, so the page and the filter move together.
 */
export function useUrlNumberedPaging(query: Record<string, string>, setQuery: (patch: Record<string, string | undefined>) => void,
  { page: pageKey = "page", size: sizeKey = "limit" }: { page?: string; size?: string } = {}, initialSize = defaultTablePageSize) {
  const requestedSize = Number(query[sizeKey]);
  const pageSize = Number.isInteger(requestedSize) && requestedSize >= 1 && requestedSize <= 100 ? requestedSize : initialSize;
  const requestedPage = Number(query[pageKey]);
  const page = Number.isInteger(requestedPage) && requestedPage > 1 ? requestedPage : 1;
  const reset = { [pageKey]: undefined } as Record<string, undefined>;
  const goToPage = (target: number) => setQuery({ [pageKey]: target > 1 ? String(target) : undefined });
  return { page, pageSize, hasPrevious: page > 1, reset, goToPage, first: () => goToPage(1),
    previous: () => goToPage(page - 1), next: () => goToPage(page + 1),
    setPageSize: (size: number) => setQuery({ [sizeKey]: size !== initialSize ? String(size) : undefined, [pageKey]: undefined }) };
}

/** A table sort stored as "column:direction". */
export function parseUrlSort(value: string | undefined): TableSort {
  const [columnId, direction] = (value || "").split(":");
  return columnId && (direction === "asc" || direction === "desc") ? { columnId, direction } : null;
}
export const urlSort = (sort: TableSort) => sort ? sort.columnId + ":" + sort.direction : undefined;

export function useUrlListPaging(scope: string, query: Record<string, string>,
  setQuery: (patch: Record<string, string | undefined>) => void, initialSize = defaultTablePageSize,
  { cursor: cursorKey = "cursor", limit: limitKey = "limit" }: { cursor?: string; limit?: string } = {}) {
  // The default keys also close the open record; prefixed keys belong to a secondary list on the same route.
  const move = (value: string | undefined) => cursorKey === "cursor" ? { cursor: value, record: undefined } : { [cursorKey]: value };
  const requestedSize = Number(query[limitKey]);
  const pageSize = Number.isInteger(requestedSize) && requestedSize >= 1 && requestedSize <= 100 ? requestedSize : initialSize;
  const cursor = query[cursorKey] || "";
  const key = JSON.stringify([scope, pageSize]);
  const [history, setHistory] = useState({ key, cursors: [cursor] });
  const cursors = history.key === key ? history.cursors : [cursor];
  if (history.key !== key) setHistory({ key, cursors });
  const index = cursors.indexOf(cursor);
  const first = () => setQuery(move(undefined));
  const page = !cursor ? 1 : index >= 0 && cursors[0] === "" ? index + 1 : undefined;
  return { page, pageSize, cursor, hasPrevious: index > 0,
    lastVisitedPage: cursors.length,
    goToPage: (target: number) => {
      if (page !== undefined && target >= 1 && target <= cursors.length)
        setQuery(move(cursors[target - 1] || undefined));
    },
    previous: () => setQuery(move(cursors[index - 1] || undefined)),
    next: (nextCursor: string) => {
      const preceding = index < 0 ? [cursor] : cursors.slice(0, index + 1);
      if (index < 0 || cursors[index + 1] !== nextCursor) setHistory({ key, cursors: [...preceding, nextCursor] });
      setQuery(move(nextCursor));
    },
    setPageSize: (size: number) => setQuery({ [limitKey]: String(size), ...move(undefined) }), first };
}
