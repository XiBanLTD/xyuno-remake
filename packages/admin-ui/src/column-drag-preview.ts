// Native drag images default to the header. Build a one-column table using only
// the rendered rows in view, so long pages do not produce enormous drag images.
export function columnDragPreview(table: HTMLTableElement, header: HTMLTableCellElement) {
  const column = header.cellIndex;
  const bounds = header.getBoundingClientRect();
  const container = table.parentElement!.getBoundingClientRect();
  const bottom = Math.min(window.innerHeight, container.bottom);
  const top = Math.max(0, container.top, bounds.bottom);
  const preview = document.createElement('div');
  preview.className = 'admin-column-drag-preview';
  preview.setAttribute('aria-hidden', 'true');
  preview.inert = true;
  Object.assign(preview.style, {
    width: `${bounds.width}px`,
    maxHeight: `${Math.max(bounds.height, bottom - bounds.top)}px`,
  });
  const snapshot = table.cloneNode(false) as HTMLTableElement;
  snapshot.removeAttribute('id');
  Object.assign(snapshot.style, { width: '100%', minWidth: '0', tableLayout: 'fixed' });
  const copyRow = (row: HTMLTableRowElement) => {
    const copy = row.cloneNode(false) as HTMLTableRowElement;
    const cell = row.cells[column].cloneNode(true) as HTMLTableCellElement;
    cell.removeAttribute('id');
    cell.removeAttribute('data-column-moving');
    cell.removeAttribute('data-column-drop');
    cell.style.height = `${row.getBoundingClientRect().height}px`;
    for (const control of cell.querySelectorAll('[role="separator"], [data-column-editor]')) control.remove();
    copy.append(cell);
    return copy;
  };
  const head = snapshot.createTHead();
  head.style.background = getComputedStyle(table.tHead!).backgroundColor;
  head.append(copyRow(header.parentElement as HTMLTableRowElement));
  const body = snapshot.createTBody();
  for (const row of table.tBodies[0].rows) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top && rect.top < bottom) body.append(copyRow(row));
  }
  preview.append(snapshot);
  document.body.append(preview);
  return preview;
}
