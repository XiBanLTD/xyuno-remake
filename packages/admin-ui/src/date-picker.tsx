import { useState, type ReactNode } from "react";
import { SelectControl } from "./select-control";
import * as Popover from "@radix-ui/react-popover";
import { DayPicker, type Matcher } from "react-day-picker";
import { zhCN } from "react-day-picker/locale";
import "react-day-picker/style.css";
import "./date-picker.css";
import calendarIcon from "./icons/calendar.svg";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  withTime?: boolean;
  required?: boolean;
  disabled?: boolean;
  min?: string;
  max?: string;
  /** Hide the caption inside the trigger when a form row already shows it; it stays in the accessible name. */
  showLabel?: boolean;
};

const pad = (value: number) => String(value).padStart(2, "0");
const dateText = (date: Date) => [String(date.getFullYear()).padStart(4, "0"), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
const timeText = (date: Date) => pad(date.getHours()) + ":" + pad(date.getMinutes());
const dayOf = (value: string) => new Date(value.slice(0, 10) + "T12:00:00");

export function DatePicker({ label, value, onChange, withTime, required, disabled, min, max, showLabel = true }: Props) {
  const [open, setOpen] = useState(false);
  const parsed = withTime ? new Date(value) : dayOf(value);
  const selected = Number.isFinite(+parsed) ? parsed : undefined;
  const [draft, setDraft] = useState<Date>();
  const [time, setTime] = useState("");
  const [month, setMonth] = useState<Date>();
  const limits: Matcher[] = [];
  if (min) limits.push({before: dayOf(min)});
  if (max) limits.push({after: dayOf(max)});
  const outsideRange = (next: string) => (!!min && (min.length > 10 ? next : next.slice(0, 10)) < min)
    || (!!max && (max.length > 10 ? next : next.slice(0, 10)) > max);
  const nextValue = draft && time ? dateText(draft) + "T" + time : "";
  const timeMin = min && draft && dateText(draft) === min.slice(0, 10) ? min.slice(11) : undefined;
  const timeMax = max && draft && dateText(draft) === max.slice(0, 10) ? max.slice(11) : undefined;
  const commit = (next: string) => { onChange(next); setOpen(false); };
  const preview = selected && (dateText(selected) + (withTime ? " " + timeText(selected) : ""));
  return <Popover.Root open={open && !disabled} onOpenChange={next => {
    if (next) {
      const initial = selected ?? new Date();
      setDraft(selected ?? (withTime ? initial : undefined));
      setMonth(initial);
      setTime(timeText(initial));
    }
    setOpen(next);
  }}>
    <Popover.Trigger type="button" disabled={disabled} aria-label={label + "：" + (preview || "未选择")}
      className="inline-flex h-8 max-w-full items-center gap-1.5 whitespace-nowrap rounded-md border border-input bg-background px-2 text-sm shadow-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
      {showLabel && <span className="text-muted-foreground">{label}</span>}
      <span className="tabular-nums">{preview || (withTime ? "选择日期时间" : "选择日期")}</span>
      <span aria-hidden="true" className="size-4 shrink-0 bg-muted-foreground" style={{mask: 'url("' + calendarIcon + '") center / contain no-repeat'}} />
    </Popover.Trigger>
    <Popover.Portal><Popover.Content align="start" sideOffset={4} collisionPadding={8} aria-label={label}
      className="z-50 w-fit max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
      <DayPicker className="admin-calendar" locale={zhCN} weekStartsOn={1} mode="single" autoFocus
        required={required} selected={draft} month={month} onMonthChange={setMonth} disabled={limits} showOutsideDays
        onSelect={(day: Date | undefined) => { setDraft(day); if (!withTime) commit(day ? dateText(day) : ""); }} />
      {withTime && <label className="mt-2 flex items-center justify-between border-t pt-2 text-sm">时间
        <input type="time" value={time} min={timeMin} max={timeMax} onChange={e => setTime(e.target.value)} className="h-8 rounded-md border bg-background px-2" />
      </label>}
      <div className="mt-2 flex items-center gap-2 border-t pt-2 text-sm">
        {!required && <button type="button" disabled={!value} className="rounded px-2 py-1 hover:bg-accent disabled:opacity-50" onClick={() => commit("")}>清除</button>}
        <button type="button" className="rounded px-2 py-1 hover:bg-accent" disabled={(!!min && dateText(new Date()) < min.slice(0, 10)) || (!!max && dateText(new Date()) > max.slice(0, 10))} onClick={() => {
          const today = new Date(); setMonth(today); setDraft(today); if (!withTime) commit(dateText(today));
        }}>今天</button>
        {withTime && <button type="button" disabled={!nextValue || outsideRange(nextValue)} className="ms-auto rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50"
          onClick={() => commit(nextValue)}>确定</button>}
      </div>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

export type DateRange = { from: string; to: string };
export type DateRangePreset = "today" | "yesterday" | "last7" | "last30" | "thisMonth" | "lastMonth";

const presetNames: Record<DateRangePreset, string> = {
  today: "今天", yesterday: "昨天", last7: "近 7 天", last30: "近 30 天", thisMonth: "本月", lastMonth: "上月",
};
export const allDateRangePresets = Object.keys(presetNames) as DateRangePreset[];

// Business dates are Beijing calendar days regardless of the browser time zone.
const shanghaiDay = (now: Date) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
export const shiftDate = (day: string, days: number) => new Date(Date.parse(day + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000 + 1;

export function presetRange(preset: DateRangePreset, now = new Date()): DateRange {
  const today = shanghaiDay(now);
  const monthStart = today.slice(0, 8) + "01";
  switch (preset) {
    case "today": return { from: today, to: today };
    case "yesterday": { const day = shiftDate(today, -1); return { from: day, to: day }; }
    case "last7": return { from: shiftDate(today, -6), to: today };
    case "last30": return { from: shiftDate(today, -29), to: today };
    case "thisMonth": return { from: monthStart, to: today };
    case "lastMonth": { const end = shiftDate(monthStart, -1); return { from: end.slice(0, 8) + "01", to: end }; }
  }
}

type RangeProps = {
  /** Accessible name of the whole range, e.g. "请求日期". */
  label: string;
  value: DateRange;
  onChange: (value: DateRange) => void;
  fromLabel?: string;
  toLabel?: string;
  required?: boolean;
  disabled?: boolean;
  min?: string;
  max?: string;
  /** Longest allowed span in days, inclusive. */
  maxDays?: number;
  presets?: DateRangePreset[];
  note?: ReactNode;
};

const later = (a?: string, b?: string) => !a ? b : !b ? a : a > b ? a : b;
const earlier = (a?: string, b?: string) => !a ? b : !b ? a : a < b ? a : b;

/** A from/to pair with Beijing-time shortcuts; it only reports values, the page decides when to query. */
export function DateRangePicker({ label, value, onChange, fromLabel = "开始日期", toLabel = "结束日期", required, disabled,
  min, max, maxDays, presets = allDateRangePresets, note }: RangeProps) {
  const span = maxDays ? maxDays - 1 : undefined;
  const fromMin = later(min, span !== undefined && value.to ? shiftDate(value.to, -span) : undefined);
  const toMax = earlier(max, span !== undefined && value.from ? shiftDate(value.from, span) : undefined);
  const allowed = (range: DateRange) => (!min || range.from >= min) && (!max || range.to <= max)
    && (!maxDays || daysBetween(range.from, range.to) <= maxDays);
  const options = presets.map(preset => ({ preset, range: presetRange(preset) }));
  const current = options.find(option => option.range.from === value.from && option.range.to === value.to)?.preset ?? "";
  return <div role="group" aria-label={label} className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
    <DatePicker label={fromLabel} value={value.from} required={required} disabled={disabled} min={fromMin} max={earlier(value.to, max)}
      onChange={from => onChange({ ...value, from })} />
    <DatePicker label={toLabel} value={value.to} required={required} disabled={disabled} min={later(value.from, min)} max={toMax}
      onChange={to => onChange({ ...value, to })} />
    {options.length > 0 && <SelectControl aria-label={label + "快捷范围"} value={current} disabled={disabled} className="h-8 w-28"
      onValueChange={preset => { const option = options.find(item => item.preset === preset); if (option) onChange(option.range); }}>
      <option value="">快捷范围</option>
      {options.map(({ preset, range }) => <option key={preset} value={preset} disabled={!allowed(range)}>{presetNames[preset]}</option>)}
    </SelectControl>}
    {note && <span className="text-xs text-muted-foreground">{note}</span>}
  </div>;
}
