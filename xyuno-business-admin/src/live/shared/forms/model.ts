import { str, type Row } from "../../infra/api";

export type Field = {
  key: string;
  label: string;
  type?:
    | "text"
    | "tel"
    | "email"
    | "password"
    | "textarea"
    | "number"
    | "datetime-local"
    | "avatar"
    | "checkbox"
    | "select";
  options?: [string, string][];
  optionsFor?: (values: Record<string, string>) => [string, string][];
  selectValues?: (choice: string, values: Record<string, string>) => Record<string, string>;
  required?: boolean;
  disabled?: boolean;
  maxLength?: number;
  placeholder?: string;
  /** Shown only while this holds for the current values; a hidden field is not part of the submitted body unless the form builds it in. */
  visible?: (values: Record<string, string>) => boolean;
};
export type FormSpec = {
  title: string;
  path: string;
  method: string;
  statusPath: string;
  fields: Field[];
  initial: Record<string, string>;
  body: (v: Record<string, string>) => Row;
  validate?: (body: Row) => void;
  confirm?: boolean;
  requireChange?: boolean;
  description?: string;
  destructive?: boolean;
  submitLabel?: string;
  conflictRequiresRefresh?: boolean;
};

export const field = (
  key: string,
  label: string,
  type: Field["type"] = "text",
  options?: [string, string][],
  required = false,
): Field => ({ key, label, type, options, required });

export const reason = field("reason", "原因", "textarea", undefined, true);
export const localDate = (v: unknown) => {
  if (!v) return "";
  const d = new Date(str(v));
  return Number.isFinite(+d)
    ? new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : "";
};
export const storedDate = (value: string, old: unknown) =>
  old && localDate(old) === value ? str(old) : new Date(value).toISOString();

export function createFormSpec(module: string, action: string, row: Row): FormSpec {
  const id = encodeURIComponent(str(row.id));
  const base = "product/" + module;
  const spec: FormSpec = {
    title: action,
    path: base + (id ? "/" + id : ""),
    method: "POST",
    statusPath: module === "cdk" ? "product/overview" : base,
    fields: [],
    initial: {},
    body: () => ({}),
  };
  return spec;
}
