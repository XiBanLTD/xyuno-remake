import { Checkbox } from '@/components/ui/checkbox'

export function PageSelectionCheckbox({ label, ids, selected, onChange, disabled }: {
  label: string;
  ids: string[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const count = ids.filter(id => selected.includes(id)).length;
  return <Checkbox aria-label={label} title={label}
    checked={count > 0 && count < ids.length ? 'indeterminate' : count > 0 && count === ids.length}
    disabled={disabled || !ids.length}
    onCheckedChange={checked => onChange(checked === true ? ids : [])} />;
}
