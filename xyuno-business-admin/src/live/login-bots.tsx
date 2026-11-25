import type { CSSProperties, ReactNode } from "react";
import "./login-bots.css";
// Creator bots hover on the board's open areas between the trace arms, each making one kind of work.
// A finished piece is beamed into the chip, the same way the login is injected on handoff.
const chip = [507, 252] as const;
type Point = readonly [number, number];
// Bot feet, where its finished work leaves the tool (relative to the feet), and the beam's bend point.
const bots: { at: Point; out: Point; bend: Point; tool: ReactNode }[] = [
  { at: [462, 96], out: [34, -41], bend: [530, 150], tool: <Canvas /> },
  { at: [726, 296], out: [36, -43], bend: [660, 240], tool: <Page /> },
  { at: [486, 470], out: [38, -41], bend: [560, 360], tool: <Screen /> },
];
// Each stroke draws in turn (--n), then the piece fades as it is beamed away.
const stroke = (d: string, n: number) =>
  <path key={n} className="login-bot-draw" d={d} pathLength="1" style={{ "--n": n } as CSSProperties} />;
function Bot() {
  return <>
    <ellipse className="login-bot-shadow" rx="13" ry="4.5" />
    <g className="login-bot-hover">
      <rect x="-3" y="-33" width="6" height="4" fill="var(--chip-side)" />
      <rect x="-10" y="-30" width="20" height="17" rx="4" fill="url(#login-ceramic)" stroke="var(--chip-edge)" strokeWidth=".8" />
      <rect className="login-bot-chest" x="-4" y="-24" width="8" height="2" rx="1" />
      <g className="login-bot-arm">
        <path d="M8 -24 L18 -28 L24 -36" />
        <circle cx="24" cy="-36" r="1.8" />
      </g>
      <rect x="-15" y="-46" width="3" height="8" rx="1" fill="var(--chip-base)" />
      <rect x="12" y="-46" width="3" height="8" rx="1" fill="var(--chip-base)" />
      <rect x="-13" y="-51" width="26" height="18" rx="6" fill="url(#login-ceramic)" stroke="var(--chip-edge)" strokeWidth=".8" />
      <rect x="-10" y="-47" width="20" height="9" rx="4" fill="var(--chip-side)" />
      <g className="login-bot-eyes">
        <circle cx="-4" cy="-42.5" r="1.7" />
        <circle cx="4" cy="-42.5" r="1.7" />
      </g>
      <path d="M0 -51V-57" stroke="var(--chip-edge)" strokeWidth=".9" />
      <circle className="login-bot-antenna" cy="-58.5" r="2" />
    </g>
  </>;
}
// Painter: a small landscape on an easel.
function Canvas() {
  return <g transform="translate(34 0)">
    <path d="M-8 0 L0 -54 L8 0 M0 -30 V-4" stroke="var(--chip-edge)" strokeWidth=".9" />
    <rect className="login-bot-panel" x="-13" y="-52" width="26" height="22" rx="1.5" />
    {["M-10 -33 L-4 -41 L0 -37 L4 -42 L10 -33",
      "M5.4 -47 a2.6 2.6 0 1 0 5.2 0 a2.6 2.6 0 1 0 -5.2 0",
      "M-10 -47 Q-6 -50 -2 -47"].map(stroke)}
  </g>;
}
// Writer: a floating page filling with lines of text.
function Page() {
  return <g transform="translate(36 0)">
    <rect className="login-bot-panel" x="-12" y="-58" width="24" height="31" rx="2" />
    {["M-8 -52 H6", "M-8 -47 H8", "M-8 -42 H3", "M-8 -37 H7", "M-8 -32 H0"].map(stroke)}
  </g>;
}
// Video: a clip rendering, with a progress bar and a live audio meter.
function Screen() {
  return <g transform="translate(38 0)">
    <rect className="login-bot-panel" x="-16" y="-52" width="32" height="22" rx="2" />
    <path d="M-3 -46 L4 -41 L-3 -36Z" fill="var(--chip-signal)" opacity=".75" />
    {stroke("M-12 -33 H12", 0)}
    {[-10, -5, 0, 5, 10].map((x, i) =>
      <rect key={x} className="login-bot-bar" x={x - 1.4} y="-24" width="2.8" height="9" rx="1"
        style={{ "--n": i } as CSSProperties} />)}
  </g>;
}
export function CreatorBots() {
  return <g className="login-bots">
    {bots.map(({ at, out, bend, tool }, i) => {
      const [x, y] = [at[0] + out[0], at[1] + out[1]];
      return <g key={i} style={{ "--bot": i } as CSSProperties}>
        <path className="login-bot-beam" pathLength="100" d={`M${x} ${y} Q${bend.join(" ")} ${chip.join(" ")}`} />
        <g transform={`translate(${at.join(" ")})`}>{tool}<Bot /></g>
      </g>;
    })}
  </g>;
}
