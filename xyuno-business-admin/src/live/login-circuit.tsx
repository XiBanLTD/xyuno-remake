import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ChipCallouts, DieFloorplan } from "./login-die";
import { CreatorBots } from "./login-bots";

type Point = readonly [number, number];

// Lay out the copper in the flat board plane. Only the finished routes are projected.
function onBoard([x, y]: Point, quarterTurns: number): Point {
  for (let turn = 0; turn < quarterTurns; turn++) [x, y] = [-y, x];
  return [507 + .99 * (x - y), 260 + .49 * (x + y)];
}

const pinPitch = 13;
const cornerOffset = Math.tan(Math.PI / 8); // Miter for a 45° turn.
const stubEnds = [-298, -235, -280, -217, -264, -246, -296, -225, -277];

function boardTrace(pin: number, trunk: boolean, end: number): Point[] {
  if (pin === 0) return [[0, -62], [0, end]];
  const side = Math.sign(pin);
  const offset = Math.abs(pin) - pinPitch;
  const bevel = offset * cornerOffset;
  const points: Point[] = [
    [13 + offset, -62], [13 + offset, -150 + bevel], [45 + offset, -182 + bevel],
  ];
  if (trunk) {
    // Each bend offsets both adjacent segments by one pin pitch.
    // The trunk stops short of the card column; the bridge routes the rest around the card.
    points.push([45 + offset, -325 - bevel], [-9 + offset, -379 - bevel], [-9 + offset, -485 + bevel]);
  } else {
    points.push([45 + offset, end]);
  }
  return points.map(([x, y]) => [side * x, y]);
}

const traces = [0, 1, 2, 3].flatMap(turn => stubEnds.map((end, index) => {
  const pin = (index - 4) * pinPitch;
  const port = turn === 1 ? -pin : pin;
  const trunk = turn < 2 && (port === 13 || port === 26);
  const points = boardTrace(pin, trunk, end).map(point => onBoard(point, turn));
  const [x, y] = points[points.length - 1];
  return { id: `${turn}-${index}`, angle: turn * 90, pin, x, y, trunk,
    active: pin === 0 || trunk || (turn < 2 ? port === -39 : Math.abs(pin) === 39),
    d: `M${points.map(point => point.join(" ")).join(" L")}` };
}));
const lanes = traces.filter(trace => trace.active);
const waveforms = ["spark", "beam", "train", "packet"] as const;
const boardPlane = "translate(507 260) matrix(.99 .49 -.99 .49 0 0)";
const chipPlane = "translate(507 255) matrix(.99 .49 -.99 .49 0 0)";

type Pulse = {
  key: number;
  lane: typeof lanes[number];
  incoming: boolean;
  waveform: typeof waveforms[number];
  duration: number;
  endsAt: number;
};

function SatelliteChips() {
  return <g>
    {lanes.filter(lane => lane.pin === 0).map(lane => {
      const memory = lane.angle % 180 === 0;
      const halfWidth = memory ? 26 : 19;
      const halfHeight = memory ? 12 : 15;
      return <g key={lane.id} transform={`translate(${lane.x} ${lane.y})`}>
        <g transform="matrix(.99 .49 -.99 .49 0 0)">
          {Array.from({ length: memory ? 8 : 6 }, (_, i) => {
            const x = (i - (memory ? 3.5 : 2.5)) * 6;
            return <path key={x} d={`M${x} ${-halfHeight - 4}v6 M${x} ${halfHeight - 2}v6`}
              stroke="var(--chip-pin)" strokeWidth="2.3" />;
          })}
          <rect x={-halfWidth} y={-halfHeight} width={halfWidth * 2} height={halfHeight * 2}
            rx="1" fill="var(--chip-side)" />
        </g>
        <g transform="translate(0 -2) matrix(.99 .49 -.99 .49 0 0)">
          <rect x={-halfWidth} y={-halfHeight} width={halfWidth * 2} height={halfHeight * 2}
            rx="1" fill="url(#login-ceramic)" stroke="var(--chip-edge)" strokeWidth=".7" />
          <circle cx={-halfWidth + 4} cy={-halfHeight + 4} r="1.3" fill="var(--chip-pin)" />
          <path d="M-9 -2H7 M-9 2H2" stroke="var(--chip-pin)" opacity=".66" />
        </g>
      </g>;
    })}
  </g>;
}

function CircuitSignals({ children }: { children: ReactNode }) {
  const [pulses, setPulses] = useState<Pulse[]>([]);
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    let timer: number;
    let sequence = 0;
    let active: Pulse[] = [];

    function send() {
      const now = performance.now();
      const completed = active.filter(pulse => pulse.endsAt <= now);
      active = active.filter(pulse => pulse.endsAt > now);
      if (active.length < 7) {
        const free = lanes.filter(lane => !active.some(pulse => pulse.lane === lane));
        // Let some transmissions receive a reply on the same trace.
        const reply = Math.random() < 0.35 ? completed[0] : undefined;
        const lane = reply?.lane ?? free[Math.floor(Math.random() * free.length)];
        const incoming = reply ? !reply.incoming : Math.random() < 0.5;
        const duration = (lane.trunk ? 3400 : 1600) + Math.random() * 1300;
        const waveform = waveforms[Math.floor(Math.random() * waveforms.length)];
        active = [...active, { key: ++sequence, lane, incoming, duration, waveform, endsAt: now + duration }];
      }
      setPulses(active);
      timer = window.setTimeout(send, 220 + Math.random() * 220);
    }

    function sync() {
      window.clearTimeout(timer);
      active = [];
      if (motion.matches && !document.hidden) send();
      else setPulses([]);
    }

    sync();
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return <>
  <g strokeLinecap="round" strokeLinejoin="round">
    {pulses.map(({ key, lane, incoming, duration, waveform }) =>
      <g key={key} className={incoming ? "login-receive" : "login-send"}
        style={{ "--flight": `${duration}ms`, "--travel-end": lane.trunk ? -323 : -103 } as CSSProperties}>
        <use className={`login-signal login-wave-${waveform}`} href={`#login-route-${lane.id}`} />
        <use className="login-port-light" href="#login-port" x={lane.x} y={lane.y} />
      </g>
    )}
  </g>
  <SatelliteChips/>
  {pulses.filter(pulse => pulse.lane.pin === 0).map(({key, lane, incoming, duration}) =>
    <g key={key} className={incoming ? "login-receive" : "login-send"}
      style={{ "--flight": `${duration}ms` } as CSSProperties}>
      <path className="login-port-light" transform={`translate(${lane.x} ${lane.y - 2})`}
        d="M-30 0 0 -15 30 0 0 15Z" fill="none" stroke="var(--chip-signal)" strokeWidth="1"/>
    </g>
  )}
  {children}
  <g transform={chipPlane}>
    {pulses.map(({ key, lane, incoming, duration }) => {
      const pin = lane.pin;
      return <g key={key} transform={`rotate(${lane.angle})`}
        className={incoming ? "login-receive" : "login-send"}
        style={{ "--flight": `${duration}ms` } as CSSProperties}>
        <path className="login-core-transfer" pathLength="100"
          d={`M${pin * .24} -12 L${pin} -41 V-56`} />
        <rect className="login-pin-ring" x={pin - 2.2} y="-58.2" width="4.4" height="4.4" />
      </g>;
    })}
  </g>
  </>;
}

export function LoginCircuit() {
  return <svg viewBox="0 0 860 640" fill="none">
  <defs>
    <linearGradient id="login-ceramic" x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
      <stop stopColor="var(--chip-face-highlight)"/><stop offset=".48" stopColor="var(--chip-face)"/><stop offset="1" stopColor="var(--chip-face-shadow)"/>
    </linearGradient>
    {/* A crisp via marker: square pad inside a targeting ring. */}
    <g id="login-port" fill="none">
      <rect x="-2.4" y="-2.4" width="4.8" height="4.8" fill="var(--chip-signal)" transform="rotate(45)"/>
      <circle r="7" stroke="var(--chip-return)" strokeWidth=".8" strokeDasharray="2.6 2"/>
    </g>
    {traces.map(lane => <path key={lane.id} id={`login-route-${lane.id}`}
      pathLength={lane.trunk ? 320 : 100} d={lane.d} />)}
    <g id="login-lead-row">
      {Array.from({ length: 17 }, (_, i) => {
        const x = (i - 8) * pinPitch / 2;
        return <g key={x} transform={`translate(${x} 0)`}>
          <rect x="-1.85" y="-69" width="3.7" height="8" rx=".6" fill="var(--chip-base)" />
          <path d="M0 -68v4l.6 2.1V-54" stroke="var(--chip-pin)" strokeWidth="2.1" />
        </g>;
      })}
    </g>
  </defs>
  {/* A narrow clearance distinguishes the board layers at trace crossings. */}
  <g className="login-route-clearance" stroke="var(--chip-clearance)" strokeWidth="4.5" strokeLinejoin="round">
    {traces.map(trace => <use key={trace.id} href={`#login-route-${trace.id}`}/>)}
  </g>
  <g className="login-route-copper" stroke="var(--chip-trace)" strokeOpacity=".8" strokeWidth="1.15" strokeLinejoin="round">
    {traces.map(trace => <g key={trace.id}>
      <use href={`#login-route-${trace.id}`} />
      <circle cx={trace.x} cy={trace.y} r={trace.trunk ? 3.3 : 2.1} fill="var(--chip-edge)"
        data-terminal={trace.trunk || undefined} />
    </g>)}
  </g>
  {/* Login handoff: packets ride the trunks from their terminals into the package. */}
  <g className="login-inject" strokeLinecap="round">
    {lanes.filter(lane => lane.trunk).map((lane, i) =>
      <use key={lane.id} href={`#login-route-${lane.id}`} style={{ "--i": i } as CSSProperties} />)}
  </g>
  <CircuitSignals>
  <g transform={boardPlane}>
    {[0, 90, 180, 270].map(angle => <use key={angle} href="#login-lead-row" transform={`rotate(${angle})`} />)}
    <rect x="-56" y="-56" width="112" height="112" rx="2" fill="var(--chip-side)" />
  </g>
  <path d="M396.12 255 507 309.88 617.88 255v5L507 314.88 396.12 260Z" fill="var(--chip-side)" />
  <g transform={chipPlane}>
    <path d="M-51 -56H55L56 -55V55L55 56H-55L-56 55V-51Z"
      fill="url(#login-ceramic)" stroke="var(--chip-edge)" strokeWidth="1" />
    <circle cx="-47" cy="-47" r="2.3" fill="var(--chip-side)" stroke="var(--chip-pin)" strokeWidth=".65" />
    <DieFloorplan />
    {/* Laser-etched package marking. */}
    <g fill="var(--chip-pin)" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" opacity=".8">
      <text x="-44" y="38" fontSize="6.4" fontWeight="700" letterSpacing=".6">XYUNO XC-1</text>
      <text x="-44" y="46" fontSize="4" letterSpacing=".4" opacity=".75">NPU · 5NM · 2611-A7</text>
    </g>
    <path d="M38 38h8v8" stroke="var(--chip-pin)" strokeWidth=".7" opacity=".6" />
    <path className="login-chip-charge" d="M-51 -56H55L56 -55V55L55 56H-55L-56 55V-51Z" />
  </g>
  </CircuitSignals>
  <CreatorBots />
  <ChipCallouts />
</svg>;
}
