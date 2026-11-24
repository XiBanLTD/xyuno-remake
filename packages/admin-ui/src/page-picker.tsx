import { SelectControl } from './select-control'
import { useState } from "react";

export function PagePicker({ page, totalPages, lastAvailable = totalPages, disabled, onChange }: {
  page: number;
  totalPages?: number;
  lastAvailable?: number;
  disabled?: boolean;
  onChange: (page: number) => void;
}) {
  const [draft, setDraft] = useState(String(page));
  const [previousPage, setPreviousPage] = useState(page);
  if (previousPage !== page) {
    setPreviousPage(page);
    setDraft(String(page));
  }
  const label = (value: number) => totalPages === undefined ? `第 ${value} 页` : `第 ${value} / ${totalPages} 页`;
  const availableHint = lastAvailable !== undefined && (totalPages === undefined || lastAvailable < totalPages)
    ? "可选择已访问的页码，以及已取得游标的下一页。" : undefined;
  const controlClass = "h-8 rounded-md border bg-background px-2 text-sm tabular-nums";
  if (lastAvailable !== undefined && lastAvailable <= 200) {
    return <SelectControl aria-label="选择页码" aria-description={availableHint} title={availableHint} value={page} disabled={disabled || lastAvailable <= 1}
      className={controlClass} onValueChange={event => onChange(Number(event))}>
      {page > lastAvailable && <option value={page}>{label(page)}</option>}
      {Array.from({length: lastAvailable}, (_, index) =>
        <option key={index + 1} value={index + 1}>{label(index + 1)}</option>)}
    </SelectControl>;
  }
  const parsed = Number(draft);
  const valid = Number.isSafeInteger(parsed) && parsed >= 1 && (lastAvailable === undefined || parsed <= lastAvailable);
  return <form className="inline-flex items-center gap-2" onSubmit={event => {
    event.preventDefault();
    if (valid && parsed !== page) onChange(parsed);
  }}>
    <label className="inline-flex items-center gap-1">第
      <input aria-label="选择页码" aria-description={availableHint} title={availableHint} type="number" min={1} max={lastAvailable} required
        className={controlClass + " w-20"} disabled={disabled} value={draft} onChange={event => setDraft(event.target.value)} />
      {totalPages !== undefined && ` / ${totalPages}`} 页
    </label>
    <button type="submit" className={controlClass} disabled={disabled || !valid || parsed === page}>跳转</button>
  </form>;
}

export function useNumberedPaging(scope: string, initialSize: number) {
  const [position, setPosition] = useState({scope,page:1,pageSize:initialSize});
  const {pageSize} = position;
  const page = scope === position.scope ? position.page : 1;
  if (scope !== position.scope) setPosition({scope,page,pageSize});
  const goToPage = (target: number) => setPosition({scope,page:target,pageSize});
  return {page, pageSize, goToPage, first: () => goToPage(1), previous: () => goToPage(page - 1),
    next: () => goToPage(page + 1), hasPrevious: page > 1,
    setPageSize: (size: number) => setPosition({scope,page:1,pageSize:size})};
}
