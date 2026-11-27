import { ListPagination as SharedPagination } from "@xinyuzhou/admin-ui";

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
  return <SharedPagination page={page} pageSize={pageSize} total={total} totalLabel={totalLabel}
    hasPrevious={page > 1} hasNext={hasNext} loading={busy} summary={summary}
    onPageSizeChange={onPageSize} onPageChange={onPageChange} lastVisitedPage={lastVisitedPage}
    lastAvailable={maxPage === undefined ? undefined : Math.min(maxPage, total === undefined ? maxPage : Math.max(1, Math.ceil(total / pageSize)))}
    onFirst={first} onPrevious={previous} onNext={next} />;
}
