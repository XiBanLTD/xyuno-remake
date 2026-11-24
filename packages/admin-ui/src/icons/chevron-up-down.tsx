// IconMCP (https://iconmcp.com/), chevron-up-down, arrows set, outline.
import type { SVGProps } from "react";

export function ChevronUpDown(props: SVGProps<SVGSVGElement>) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M5 5.5 L8 2.5 L11 5.5" />
    <line x1="3.5" y1="8" x2="12.5" y2="8" />
    <path d="M5 10.5 L8 13.5 L11 10.5" />
  </svg>;
}
