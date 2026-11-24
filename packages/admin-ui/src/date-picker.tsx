import { useState } from "react";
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
};

const pad = (value: number) => String(value).padStart(2, "0");
const dateText = (date: Date) => [String(date.getFullYear()).padStart(4, "0"), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
const timeText = (date: Date) => pad(date.getHours()) + ":" + pad(date.getMinutes());
const dayOf = (value: string) => new Date(value.slice(0, 10) + "T12:00:00");

export function DatePicker({ label, value, onChange, withTime, required, disabled, min, max }: Props) {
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
      <span className="text-muted-foreground">{label}</span>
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
