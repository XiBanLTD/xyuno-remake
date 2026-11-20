export function PageSelectionCheckbox({ label, ids, selected, onChange, disabled }: {
  label: string;
  ids: string[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const count = ids.filter(id => selected.includes(id)).length;
  return <input type="checkbox" aria-label={label} title={label}
    checked={count > 0 && count === ids.length}
    ref={node => { if (node) node.indeterminate = count > 0 && count < ids.length; }}
    disabled={disabled || !ids.length}
    onChange={event => onChange(event.target.checked ? ids : [])} />;
}
