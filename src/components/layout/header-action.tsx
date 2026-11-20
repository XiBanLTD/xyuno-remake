import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const HeaderActionTarget = createContext<HTMLSpanElement | null>(null);

export function HeaderAction({ children }: { children: ReactNode }) {
  const target = useContext(HeaderActionTarget);
  return target && createPortal(children, target);
}
