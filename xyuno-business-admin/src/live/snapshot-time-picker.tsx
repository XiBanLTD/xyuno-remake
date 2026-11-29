import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { DayPicker } from "react-day-picker";
import { zhCN } from "react-day-picker/locale";
import { SelectControl } from "@xinyuzhou/admin-ui";
import calendarIcon from "../assets/icons/calendar.svg";
import "react-day-picker/style.css";
import "../../../packages/admin-ui/src/date-picker.css";

type Props = { times: string[]; value: string; hourly: boolean; label: string; onChange: (value: string) => void };
// Match the board's Shanghai calendar buckets without interpreting a calendar date as an instant.
const calendarText = (time: string) => new Date(Date.parse(time) + 8 * 3600000).toISOString().slice(0, 16);
const calendarDay = (day: string) => new Date(day + "T12:00:00");
const dateText = (day: Date) => [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");

export function SnapshotTimePicker({ times, value, hourly, label, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState<Date>();
  const dates = times.map(time => ({ time, day: calendarText(time).slice(0, 10), hour: calendarText(time).slice(11) }));
  const selected = dates.find(date => date.time === value);
  const days = new Set(dates.map(date => date.day));
  const first = dates[0]?.day;
  const last = dates.at(-1)?.day;
  const choose = (day?: Date) => {
    if (!day) { onChange(""); setOpen(false); return; }
    const options = dates.filter(date => date.day === dateText(day));
    const next = (hourly && options.find(date => date.hour === selected?.hour)) || options[0];
    if (next) onChange(next.time);
    setOpen(false);
  };
  return <div className="snapshot-time-picker">
    <Popover.Root open={open} onOpenChange={next => {
      if (next) setMonth(calendarDay(selected?.day ?? last!));
      setOpen(next);
    }}>
      <Popover.Trigger type="button" disabled={!times.length} aria-label={label + "快照明细：" + (selected?.day ?? "选择日期")}
        className="snapshot-time-date inline-flex h-8 items-center gap-2 rounded-md border border-input bg-background px-2 text-sm shadow-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
        <span>{selected?.day ?? "选择日期"}</span>
        <span aria-hidden="true" className="size-4 shrink-0 bg-muted-foreground" style={{ mask: `url("${calendarIcon}") center / contain no-repeat` }} />
      </Popover.Trigger>
      <Popover.Portal><Popover.Content align="start" sideOffset={4} collisionPadding={8} aria-label={label + "快照日期"}
        className="z-50 w-fit max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
        <DayPicker className="admin-calendar" locale={zhCN} weekStartsOn={1} mode="single" autoFocus showOutsideDays
          selected={selected ? calendarDay(selected.day) : undefined} month={month} onMonthChange={setMonth}
          startMonth={first ? calendarDay(first) : undefined} endMonth={last ? calendarDay(last) : undefined}
          disabled={day => !days.has(dateText(day))} onSelect={choose} />
        <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">北京时间 · 仅可选择当前图表范围内的日期</p>
        <button type="button" disabled={!selected} className="mt-2 rounded px-2 py-1 text-sm hover:bg-accent disabled:opacity-50" onClick={() => choose()}>清除</button>
      </Popover.Content></Popover.Portal>
    </Popover.Root>
    {hourly && <SelectControl aria-label={label + "快照小时"} value={selected?.time ?? ""} disabled={!selected}
      onValueChange={onChange}>
      <option value="">选择小时</option>
      {dates.filter(date => date.day === selected?.day).map(date => <option key={date.time} value={date.time}>{date.hour}</option>)}
    </SelectControl>}
    {selected && <button type="button" aria-label={"清除" + label + "快照明细"} className="snapshot-time-clear" onClick={() => onChange("")}>清除</button>}
  </div>;
}
