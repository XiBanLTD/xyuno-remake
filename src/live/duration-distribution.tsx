import { useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { str, type Row } from "./api";

const colors = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)"];

export function DurationDistribution({ groups }: { groups: Row[] }) {
  const [selected, setSelected] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const total = groups.reduce((sum, row) => sum + Number(row.value), 0);
  const current = groups.find(row => row.label === (preview ?? selected));
  const percent = (n: number) => (n / total * 100).toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + "%";
  function toggle(label: string) {
    setSelected(previous => previous === label ? undefined : label);
    setPreview(undefined);
  }

  return <>
    <p>统计所选时段内最后活跃的用户，按其累计在线时长分组。</p>
    <div className="board-donut" data-empty={!total} onKeyDown={e => {
      if (e.key === "Escape") { setSelected(undefined); setPreview(undefined); }
    }}>
      <div aria-hidden="true">
        {total > 0 && <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <PieChart accessibilityLayer={false}>
            <Pie data={groups} dataKey="value" nameKey="label" innerRadius="63%" outerRadius="89%"
              rootTabIndex={-1} isAnimationActive={false}
              onMouseEnter={(_, i) => setPreview(str(groups[i].label))}
              onMouseLeave={() => setPreview(undefined)}
              onClick={(_, i) => toggle(str(groups[i].label))}>
              {groups.map((r, i) => <Cell key={str(r.label)} fill={colors[i % colors.length]}
                opacity={current && current.label !== r.label ? 0.35 : 1} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>}
        <strong>{Number(current ? current.value : total).toLocaleString()}<small>{current ? "该组人数" : "总人数"}</small></strong>
      </div>
      <ul aria-label="在线时长分组">
        {groups.map((r, i) => {
          const label = str(r.label);
          return <li key={label}><button type="button" aria-pressed={selected === label}
            disabled={!total} data-active={current?.label === label}
            onMouseEnter={() => setPreview(label)} onMouseLeave={() => setPreview(undefined)}
            onFocus={() => setPreview(label)} onBlur={() => setPreview(undefined)}
            onClick={() => toggle(label)}>
            <i style={{background: colors[i % colors.length]}} />
            {label}<b>{Number(r.value).toLocaleString()} 人</b>
          </button></li>;
        })}
      </ul>
    </div>
    <p className="board-duration-detail" aria-live="polite">{current
      ? str(current.label) + " · " + Number(current.value).toLocaleString() + " 人，占 " + total.toLocaleString() + " 人的 " + percent(Number(current.value))
      : total ? "共 " + total.toLocaleString() + " 人，选择分组可查看占比。" : "所选时段暂无符合条件的用户。"}</p>
  </>;
}
