import { useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { str, type Row } from "../../infra/api";
import { seriesColor } from "../../shared/charts/chart-style";

export function DurationDistribution({ groups }: { groups: Row[] }) {
  const [selected, setSelected] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const total = groups.reduce((sum, row) => sum + Number(row.value), 0);
  const current = groups.find(row => row.label === (preview ?? selected));
  const percent = (n: number) => {
    if (!total) return "—";
    const value = n / total * 100;
    return value > 0 && value < 0.1 ? "<0.1%" : value.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + "%";
  };
  function toggle(label: string) {
    setSelected(previous => previous === label ? undefined : label);
    setPreview(undefined);
  }

  return <>
    <p>统计所选时段内最后活跃的用户，按其累计在线时长分组。</p>
    <div className="board-donut" data-empty={!total} onKeyDown={e => {
      if (e.key === "Escape") { setSelected(undefined); setPreview(undefined); }
    }}>
      <div className="board-donut-chart" aria-hidden="true">
        {total > 0 && <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <PieChart accessibilityLayer={false}>
            <Pie data={groups} dataKey="value" nameKey="label" innerRadius="68%" outerRadius="94%" stroke="none"
              rootTabIndex={-1} isAnimationActive={false}
              onMouseEnter={(_, i) => setPreview(str(groups[i].label))}
              onMouseLeave={() => setPreview(undefined)}
              onClick={(_, i) => toggle(str(groups[i].label))}>
              {groups.map((r, i) => <Cell key={str(r.label)} fill={seriesColor(i)}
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
            <i aria-hidden="true" style={{background: seriesColor(i)}} />
            <span className="board-donut-label">{label}</span>
            <b>{Number(r.value).toLocaleString()} 人</b>
            <span className="board-donut-percent">{percent(Number(r.value))}</span>
          </button></li>;
        })}
      </ul>
    </div>
    <p className="board-duration-detail" aria-live="polite">{current
      ? str(current.label) + " · " + Number(current.value).toLocaleString() + " 人，占 " + total.toLocaleString() + " 人的 " + percent(Number(current.value))
      : total ? "共 " + total.toLocaleString() + " 人，点击分组锁定，按 Esc 恢复全部。" : "所选时段暂无符合条件的用户。"}</p>
  </>;
}
