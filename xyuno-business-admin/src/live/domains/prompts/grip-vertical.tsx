import type { SVGProps } from 'react';

// IconMCP (https://iconmcp.com/), interface set, grip-vertical, outline.
export function GripVertical(props: SVGProps<SVGSVGElement>) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" {...props}>
    <circle cx="6" cy="3.75" r=".825" /><circle cx="10" cy="3.75" r=".825" />
    <circle cx="6" cy="8" r=".825" /><circle cx="10" cy="8" r=".825" />
    <circle cx="6" cy="12.25" r=".825" /><circle cx="10" cy="12.25" r=".825" />
  </svg>;
}
