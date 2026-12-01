import { defaultTablePageSize } from "@xinyuzhou/admin-ui";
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
