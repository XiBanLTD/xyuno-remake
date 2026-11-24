import type { CSSProperties } from "react";
const cores = [[-27, -25], [-12, -25], [-27, -10], [-12, -10]] as const;
const sramBanks = Array.from({ length: 6 }, (_, i) => `M${7.3 + i * 3.6} -23v24`).join(" ");
const phyLanes = Array.from({ length: 12 }, (_, i) => `M${-24 + i * 4.4} 9v3`).join(" ");
// Drawn in the chip plane: four compute cores, SRAM banks and a PHY strip.
export function DieFloorplan() {
  return <g>
    <rect x="-30" y="-28" width="60" height="56" rx=".6" fill="var(--chip-side)" stroke="var(--chip-edge)" strokeWidth=".6" />
    <clipPath id="login-die-clip"><rect x="-30" y="-28" width="60" height="56" /></clipPath>
    <g fill="none" stroke="var(--chip-edge)" strokeWidth=".45">
      {cores.map(([x, y], index) => <g key={index}>
        <rect className="login-die-core" style={{ "--core": index } as CSSProperties}
          x={x} y={y} width="13" height="13" fill="var(--chip-signal)" stroke="none" />
        <rect x={x} y={y} width="13" height="13" />
        <path d={coreDetail(x, y)} opacity=".55" />
      </g>)}
      <rect x="4" y="-25" width="23" height="28" />
      <path d={sramBanks} opacity=".7" />
      <rect x="-27" y="7" width="54" height="7" />
      <path d={phyLanes} stroke="var(--chip-pin)" />
      <path d="M-27 18h20 M-27 21h12 M10 18h17 M17 21h10" opacity=".5" />
    </g>
    <g clipPath="url(#login-die-clip)">
      <rect className="login-die-scan" x="-30" y="-29" width="60" height="1.2" fill="var(--chip-signal)" />
    </g>
  </g>;
}
function coreDetail(x: number, y: number) {
  return `M${x + 2} ${y + 3}h5 M${x + 2} ${y + 5.5}h9 M${x + 2} ${y + 8}h7`;
}
type Callout = { at: number[]; bend: number[]; end: number[]; label: string; value: string };
// Screen-space engineering callouts, so labels stay upright over the isometric board.
const callouts: Callout[] = [
  { at: [505, 236], bend: [468, 150], end: [360, 150], label: "COMPUTE x4", value: "3.2 GHz" },
  { at: [533, 257], bend: [628, 178], end: [748, 178], label: "SRAM 64 MB", value: "ECC" },
  { at: [497, 262], bend: [430, 372], end: [318, 372], label: "PHY PCIe 5.0", value: "x16" },
];
export function ChipCallouts() {
  return <g className="login-callouts" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontSize="9">
    {callouts.map(({ at, bend, end, label, value }, index) => {
      const left = end[0] < bend[0];
      const anchor = left ? "start" : "end";
      return <g key={label} style={{ "--callout": index } as CSSProperties}>
        <path className="login-callout-line" d={`M${at.join(" ")} L${bend.join(" ")} H${end[0]}`} />
        <circle cx={at[0]} cy={at[1]} r="1.8" fill="var(--chip-signal)" />
        <text x={end[0]} y={bend[1] - 5} textAnchor={anchor} className="login-callout-label">{label}</text>
        <text x={end[0]} y={bend[1] + 12} textAnchor={anchor} className="login-callout-value">{value}</text>
      </g>;
    })}
  </g>;
}
