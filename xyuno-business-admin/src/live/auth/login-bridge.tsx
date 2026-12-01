import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import "./login-bridge.css";
type Lane = { d: string; x: number; y: number; state: "idle" | "ready" | "active" };
// A row is ready once it holds input, the slider is confirmed, or the submit button is enabled.
function rowState(row: HTMLElement): Lane["state"] {
  if (row.contains(document.activeElement)) return "active";
  if (row instanceof HTMLInputElement) return row.value ? "ready" : "idle";
  if (row instanceof HTMLButtonElement) return row.disabled ? "idle" : "ready";
  return row.dataset.complete === "true" ? "ready" : "idle";
}
const center = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
};
const gutter = 12; // Gap between the card's right edge and the innermost lane.
const pitch = 8;
const bevel = 8;
// Nested lanes grow their first chamfer so the parallel diagonals stay one pitch apart.
const nestedBevel = pitch * (2 - Math.SQRT2);
// Continues the chip's trunk traces around the card's right side and lands each one on a form row,
// so the board visibly feeds the card without running underneath it. Trunks above the card turn down,
// trunks below turn up, and each group nests so no two lanes cross.
// Positions are measured because the two sides scale independently.
export function LoginBridge({ frozen }: { frozen: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const [lanes, setLanes] = useState<Lane[]>([]);
  useLayoutEffect(() => {
    // Keep the lanes where they are while the login is in flight, so the injection follows the drawn routes.
    if (frozen) return;
    const scene = svg.current!.closest(".login-scene")!;
    const form = scene.querySelector(".login-panel > form")!;
    const chip = scene.querySelector(".login-circuit svg")!;
    const wide = window.matchMedia("(min-width: 64rem)");
    function measure() {
      if (!wide.matches) { setLanes([]); return; }
      const origin = scene.getBoundingClientRect();
      const card = form.getBoundingClientRect();
      const edge = card.right - origin.left;
      const top = card.top - origin.top;
      const bottom = card.bottom - origin.top;
      const middle = (top + bottom) / 2;
      const ends = [...chip.querySelectorAll("[data-terminal]")].map(center)
        .map(({ x, y }) => ({ x: x - origin.left, y: y - origin.top })).sort((a, b) => a.y - b.y);
      const rows = [...form.querySelectorAll<HTMLElement>("[data-bridge]")]
        .map(row => ({ state: rowState(row), y: center(row).y - origin.top }));
      if (!rows.length) { setLanes([]); return; }
      const above = ends.filter(end => end.y < middle).length;
      const spread = ends.map((_, i) => ends.length < 2 ? 0 : Math.round(i * (rows.length - 1) / (ends.length - 1)));
      // Above the card the outermost trunk takes the lowest of its rows, so the lanes nest instead of crossing.
      const picks = [...spread.slice(0, above).reverse(), ...spread.slice(above)];
      setLanes(ends.map((end, i) => {
        // Lanes that share a row sit side by side, one pitch apart, in trunk order.
        const shared = picks.flatMap((pick, j) => pick === picks[i] ? [j] : []);
        const y = rows[picks[i]].y + (shared.indexOf(i) - (shared.length - 1) / 2) * pitch;
        const down = i < above;
        const depth = down ? above - 1 - i : i - above;
        const column = edge + gutter + depth * pitch;
        const turn = bevel + depth * nestedBevel;
        const s = down ? 1 : -1;
        // Run clear of the card: terminals level with the card first rise above it or drop below it.
        const clear = down ? Math.min(end.y, top - gutter - depth * pitch)
          : Math.max(end.y, bottom + gutter + depth * pitch);
        const climb = clear === end.y ? "" : `V${clear + s * turn}L${end.x + turn} ${clear}`;
        return { state: rows[picks[i]].state, x: edge, y,
          d: `M${end.x} ${end.y}${climb}H${column - turn}L${column} ${clear + s * turn}`
            + `V${y - s * bevel}L${column - bevel} ${y}H${edge}` };
      }));
    }
    measure();
    const resize = new ResizeObserver(measure);
    [scene, form, chip].forEach(element => resize.observe(element));
    const rows = new MutationObserver(measure);
    rows.observe(form, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-complete", "disabled"] });
    const events = ["input", "focusin", "focusout"];
    events.forEach(name => form.addEventListener(name, measure));
    wide.addEventListener("change", measure);
    return () => {
      resize.disconnect(); rows.disconnect(); wide.removeEventListener("change", measure);
      events.forEach(name => form.removeEventListener(name, measure));
    };
  }, [frozen]);
  return <svg ref={svg} className="login-bridge" aria-hidden="true" fill="none">
    {lanes.map((lane, i) => <g key={i} data-state={lane.state} style={{ "--i": i } as CSSProperties}>
      <path className="login-bridge-copper" d={lane.d} />
      <path className="login-bridge-signal" d={lane.d} pathLength="100" />
      <rect className="login-bridge-pad" x={lane.x - 3} y={lane.y - 4} width="6" height="8" rx="1.5" />
    </g>)}
  </svg>;
}
