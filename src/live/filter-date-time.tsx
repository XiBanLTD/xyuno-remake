import { useId, useState } from "react";
import calendarIcon from "@/assets/icons/calendar.svg";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const pad = (n: number) => String(n).padStart(2, "0");
const datePart = (d: Date) => [String(d.getFullYear()).padStart(4, "0"), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
const timePart = (d: Date) => pad(d.getHours()) + ":" + pad(d.getMinutes());
const selectStyle = "h-8 rounded-md border border-input bg-background px-1.5 text-sm tabular-nums";

export function FilterDateTime({ label, value, onChange }: {
  label: string; value: string; onChange: (value: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const parsed = new Date(value);
  const selected = Number.isFinite(+parsed) ? parsed : null;
  return <Popover open={open} onOpenChange={setOpen}>
    <label htmlFor={id} className="text-sm">
      <span>{label}</span>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" aria-label={label + "：" + (selected ? datePart(selected) + " " + timePart(selected) : "未选择")}
          className="w-full min-w-0 justify-between gap-1 px-2 text-start font-normal sm:px-3">
          <span className={selected ? "truncate tabular-nums" : "truncate text-muted-foreground"}>{selected ? datePart(selected) + " " + timePart(selected) : "选择日期时间"}</span>
          <span aria-hidden="true" className="size-4 shrink-0 bg-muted-foreground" style={{mask: `url("${calendarIcon}") center / contain no-repeat`}} />
        </Button>
      </PopoverTrigger>
    </label>
    <PopoverContent align="start" collisionPadding={8} aria-label={label} className="w-72 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-xl p-3 shadow-lg">
      {open && <CalendarPanel initial={selected} onChoose={next => { onChange(next); setOpen(false); }} />}
    </PopoverContent>
  </Popover>;
}

function CalendarPanel({ initial, onChoose }: { initial: Date | null; onChoose: (value: string) => void }) {
  const today = new Date();
  const [day, setDay] = useState(datePart(initial ?? today));
  const [time, setTime] = useState(timePart(initial ?? today));
  const [month, setMonth] = useState(() => {
    const first = new Date(initial ?? today);
    first.setDate(1);
    return first;
  });
  const year = month.getFullYear();
  const index = month.getMonth();
  const offset = (month.getDay() + 6) % 7;
  const nextMonth = (year: number, index: number) => {
    const next = new Date(month);
    next.setFullYear(year, index, 1);
    return next;
  };
  const lastDay = nextMonth(year, index + 1);
  lastDay.setDate(0);
  const changeMonth = (delta: number) => setMonth(nextMonth(year, index + delta));
  const [hour, minute] = time.split(":");

  return <>
    <div className="mb-3 flex items-center justify-between gap-1">
      <div className="flex items-center gap-1 text-sm font-semibold">
        <input key={year} aria-label="年份" type="number" min="1" defaultValue={year}
          className="h-8 w-[4.8rem] rounded-md border border-input bg-background pl-2 tabular-nums"
          onBlur={e => {
            const n = e.currentTarget.valueAsNumber;
            if (Number.isInteger(n) && n > 0 && Number.isFinite(+nextMonth(n, index))) setMonth(nextMonth(n, index));
            else e.currentTarget.value = String(year);
          }}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
        年
        <select className={selectStyle} aria-label="月份" value={index} onChange={e => setMonth(nextMonth(year, Number(e.target.value)))}>
          {Array.from({length: 12}, (_, m) => <option key={m} value={m}>{m + 1} 月</option>)}
        </select>
      </div>
      <div className="flex">
        <Button type="button" variant="ghost" size="sm" disabled={year === 1 && index === 0} onClick={() => changeMonth(-1)} className="px-1.5 text-xs">上月</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => changeMonth(1)} className="px-1.5 text-xs">下月</Button>
      </div>
    </div>
    <div className="grid grid-cols-7 gap-y-0.5 text-center">
      {weekdays.map(w => <span key={w} className="pb-1 text-xs text-muted-foreground">{w}</span>)}
      {Array.from({length: lastDay.getDate()}, (_, i) => {
        const date = new Date(month);
        date.setDate(i + 1);
        const stamp = datePart(date);
        return <button key={stamp} type="button" aria-label={stamp} aria-pressed={stamp === day}
          aria-current={stamp === datePart(today) ? "date" : undefined}
          style={i === 0 ? {gridColumnStart: offset + 1} : undefined}
          className="m-auto size-8 rounded-md text-sm tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=date]:underline aria-[current=date]:underline-offset-4 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          onClick={() => setDay(stamp)}>{i + 1}</button>;
      })}
    </div>
    <div className="mt-3 flex items-center justify-between border-t pt-3">
      <span className="text-sm text-muted-foreground">时间</span>
      <div className="flex items-center gap-1">
        <select className={selectStyle} aria-label="小时" value={hour} onChange={e => setTime(e.target.value + ":" + minute)}>
          {Array.from({length: 24}, (_, h) => <option key={h}>{pad(h)}</option>)}
        </select>
        <span aria-hidden="true">:</span>
        <select className={selectStyle} aria-label="分钟" value={minute} onChange={e => setTime(hour + ":" + e.target.value)}>
          {Array.from({length: 60}, (_, m) => <option key={m}>{pad(m)}</option>)}
        </select>
      </div>
    </div>
    <div className="mt-3 flex items-center gap-1">
      <Button type="button" variant="ghost" size="sm" onClick={() => onChoose("")}>清除</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => {
        const first = new Date(today);
        first.setDate(1);
        setMonth(first);
        setDay(datePart(today));
      }}>今天</Button>
      <Button type="button" size="sm" className="ms-auto" onClick={() => onChoose(day + "T" + time)}>确定</Button>
    </div>
  </>;
}
