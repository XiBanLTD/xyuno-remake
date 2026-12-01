import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function Choice({
  value,
  onChange,
  options,
  label: caption,
  disabled = false,
  inline = false,
  formField = false,
}: {
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
  label: string;
  disabled?: boolean;
  inline?: boolean;
  formField?: boolean;
}) {
  return (
    <label className={inline ? "inline-flex min-w-0 max-w-full text-sm" : formField ? "admin-form-field" : "grid gap-2 text-sm"}>
      <span className={inline ? "sr-only" : formField ? "font-medium" : undefined}>{caption}</span>
      <Select
        value={value || "__all"}
        onValueChange={(v) => onChange(v === "__all" ? "" : v)}
        disabled={disabled}
      >
        <SelectTrigger size={inline ? "sm" : "default"} className={inline ? "max-w-full gap-1.5 px-2 *:data-[slot=select-value]:max-w-44" : "w-full"} aria-label={inline ? caption : undefined}>
          {inline && <span aria-hidden="true" className="text-muted-foreground">{caption}</span>}
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, t]) => (
            <SelectItem key={v} value={v || "__all"}>
              {t}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
