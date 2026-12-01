import { memo, useRef, type PointerEvent, type ReactNode } from "react";
import { LoginBridge } from "./login-bridge";
import { LoginCircuit } from "./login-circuit";
import "./login-scene.css";

const CircuitBackdrop = memo(LoginCircuit);

// "sending": credentials are with the server. "handoff": the session is confirmed and is being injected into the chip.
export type LoginStage = "sending" | "handoff";
export function LoginScene({ children, stage }: { children: ReactNode; stage?: LoginStage }) {
  const light = useRef<HTMLDivElement>(null);

  function illuminate(event: PointerEvent<HTMLDivElement>) {
    const glow = light.current;
    if (event.pointerType !== "mouse" || !glow || !window.matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    glow.style.transform = `translate3d(${event.clientX - bounds.left}px, ${event.clientY - bounds.top}px, 0)`;
    glow.dataset.visible = "true";
  }

  function fade() {
    light.current?.removeAttribute("data-visible");
  }

  return <div className="login-scene relative isolate grid min-h-svh" data-stage={stage}
    onPointerMove={illuminate} onPointerLeave={fade} onPointerCancel={fade}>
    <div aria-hidden="true" className="login-art">
      <div className="login-circuit"><CircuitBackdrop /></div>
    </div>
    <LoginBridge frozen={stage !== undefined} />
    <div aria-hidden="true" className="login-light-field">
      <div className="login-glow" ref={light} />
    </div>
    {children}
  </div>;
}
