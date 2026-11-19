import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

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
    points.push([45 + offset, -325 - bevel], [-9 + offset, -379 - bevel],
      [-9 + offset, -485 + bevel], [198 + offset, -692 + bevel]);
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
const chipPlane = "translate(507 232) matrix(.99 .49 -.99 .49 0 0)";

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
      const halfWidth = memory ? 31 : 24;
      const halfHeight = memory ? 18 : 24;
      const outline = { x: -halfWidth, y: -halfHeight, width: halfWidth * 2, height: halfHeight * 2, rx: 2 };
      return <g key={lane.id} transform={`translate(${lane.x} ${lane.y})`}>
        <g transform="matrix(.99 .49 -.99 .49 0 0)">
          <rect {...outline} fill="#264636" stroke="#9bc2a5" strokeWidth="5" strokeDasharray="2 5"/>
        </g>
        <g transform="translate(0 -5) matrix(.99 .49 -.99 .49 0 0)">
          <rect {...outline} fill="url(#login-ceramic)" stroke="url(#login-edge)" strokeWidth="1.6"/>
          {memory
            ? <g fill="#203e31" stroke="#81b69a">{[-18, -5, 8].map(x =>
                <rect key={x} x={x} y="-10" width="9" height="20" rx="1.5"/>)}</g>
            : <g stroke="#91cbaa"><rect x="-14" y="-14" width="28" height="28" rx="2"/>
                <path d="M-8 -8H8V8H-8Z" fill="url(#login-vias)"/></g>}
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
      <ellipse className="login-port-light" cx={lane.x} cy={lane.y - 5} rx="26" ry="14" fill="url(#login-core-glow)"/>
    </g>
  )}
  {children}
  <g transform={chipPlane}>
    {pulses.map(({ key, lane, incoming, duration }) => {
      const pin = lane.pin * .68;
      return <g key={key} transform={`rotate(${lane.angle})`}
        className={incoming ? "login-receive" : "login-send"}
        style={{ "--flight": `${duration}ms` } as CSSProperties}>
        <path className="login-core-transfer" pathLength="100"
          d={`M${pin * .4} -17 L${pin} -38 V-52`} />
        <g transform={`translate(${pin} -52)`}>
          <circle className="login-pin-ring" r="6.5" />
        </g>
      </g>;
    })}
  </g>
  </>;
}

export function LoginCircuit() {
  return <svg viewBox="0 0 860 640" fill="none">
  <defs>
    <linearGradient id="login-ceramic" x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
      <stop stopColor="#568c74"/><stop offset=".48" stopColor="#285343"/><stop offset="1" stopColor="#133529"/>
    </linearGradient>
    <linearGradient id="login-edge">
      <stop stopColor="#629b7d"/><stop offset=".56" stopColor="#9fe4b9"/><stop offset="1" stopColor="#39765a"/>
    </linearGradient>
    <radialGradient id="login-aura">
      <stop stopColor="#55d28d" stopOpacity=".22"/><stop offset="1" stopColor="#55d28d" stopOpacity="0"/>
    </radialGradient>
    <radialGradient id="login-core-glow">
      <stop stopColor="#a0ffd1" stopOpacity=".7"/><stop offset=".58" stopColor="#62edaa" stopOpacity=".28"/><stop offset="1" stopColor="#62edaa" stopOpacity="0"/>
    </radialGradient>
    <g id="login-port" stroke="none">
      <circle r="11" fill="url(#login-core-glow)"/><circle r="3.3" fill="#b3f9ce"/>
      <circle r="6.5" fill="none" stroke="#91e6b1" strokeWidth=".9"/>
    </g>
    <pattern id="login-vias" width="14" height="14" patternUnits="userSpaceOnUse">
      <circle cx="7" cy="7" r="1" fill="#9bdcb6" opacity=".5"/>
    </pattern>
    {traces.map(lane => <path key={lane.id} id={`login-route-${lane.id}`}
      pathLength={lane.trunk ? 320 : 100} d={lane.d} />)}
    <g id="login-contacts" stroke="#99dcad" strokeWidth="3.5" strokeDasharray="3 6">
      <path d="M-51 -65h102 M-51 65h102 M-65 -51v102 M65 -51v102"/>
    </g>
  </defs>
  <ellipse cx="507" cy="249" rx="300" ry="160" fill="url(#login-aura)"/>
  {/* A narrow clearance distinguishes the board layers at trace crossings. */}
  <g stroke="#14221c" strokeWidth="4.5" strokeLinejoin="round">
    {traces.map(trace => <use key={trace.id} href={`#login-route-${trace.id}`}/>)}
  </g>
  <g stroke="#659e80" strokeOpacity=".64" strokeWidth="1.15" strokeLinejoin="round">
    {traces.map(trace => <g key={trace.id}>
      <use href={`#login-route-${trace.id}`} />
      <circle cx={trace.x} cy={trace.y} r={trace.trunk ? 3.3 : 2.1} fill="#19362a" />
    </g>)}
  </g>
  <CircuitSignals>
  <g transform={boardPlane}>
    <rect x="-76" y="-76" width="152" height="152" rx="6" stroke="#87c6a3" strokeDasharray="3 7" opacity=".62"/>
    <rect x="-63" y="-63" width="126" height="126" rx="5" fill="#294d3c" stroke="#82b994"/>
    <use href="#login-contacts"/>
  </g>
  <path d="m397 241 110 55 110-55v13l-110 55-110-55z" fill="#244b37" stroke="#71a486"/>
  <path d="m507 183 110 55v5l-110 55-110-55v-5z" fill="url(#login-ceramic)" stroke="url(#login-edge)" strokeWidth="1.5"/>
  <g transform={chipPlane}>
    <rect x="-50" y="-50" width="100" height="100" rx="4" fill="url(#login-ceramic)" stroke="url(#login-edge)"/>
    <rect x="-42" y="-42" width="84" height="84" rx="2" fill="url(#login-vias)" stroke="#8ac39f" strokeOpacity=".4"/>
    <g className="login-core-light" opacity=".42">
      <circle r="39" fill="url(#login-core-glow)"/>
      <rect x="-23" y="-23" width="46" height="46" rx="3" fill="#34684d" fillOpacity=".48" stroke="#a3edbe" strokeWidth="1.2"/>
      <path d="M-31 -20v-11h11 M20 -31h11v11 M31 20v11h-11 M-20 31h-11v-11" stroke="#97eeb5" strokeWidth="1.6"/>
    </g>
    <g stroke="#b6e8c8" opacity=".74"><path d="m-18 -12 30 30m-30 0 30-30"/><path d="m-8 -17 26 26" opacity=".55"/></g>
  </g>
  </CircuitSignals>
</svg>;
}
