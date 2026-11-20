// IconMCP (https://iconmcp.com/), columns-3, interface set, outline.
import type { SVGProps } from "react";

export function Columns3({ size = 16, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg width={size} height={size} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <g>
        <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
        <line x1="6" y1="2.75" x2="6" y2="13.25" />
        <line x1="10" y1="2.75" x2="10" y2="13.25" />
      </g>
    </svg>
  );
}
