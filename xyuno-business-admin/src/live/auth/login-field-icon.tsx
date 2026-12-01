// IconMCP (https://iconmcp.com/), generic, devices and security sets, outline.
const shapes = {
  check: <path pathLength="1" d="M2.75 8.5 L6.25 12 L13.25 4.5" />,
  smartphone: <>
    <rect x="4" y="1.75" width="8" height="12.5" rx="2" />
    <line x1="7" y1="11.75" x2="9" y2="11.75" />
  </>,
  otp: <>
    <g fill="currentColor" stroke="none">
      <circle cx="3.75" cy="6.25" r=".88" />
      <circle cx="8" cy="6.25" r=".88" />
      <circle cx="12.25" cy="6.25" r=".88" />
    </g>
    <path d="M2.75 10.25h2m2.25 0h2m2.25 0h2" />
  </>,
  user: <>
    <circle cx="8" cy="5" r="2.75" />
    <path d="M2.75 13.75 C3.3 11.15 5.4 9.5 8 9.5 C10.6 9.5 12.7 11.15 13.25 13.75" />
  </>,
  lock: <>
    <path d="M5.25 7 V5 A2.75 2.75 0 0 1 10.75 5 V7" />
    <rect x="3" y="7" width="10" height="7" rx="2" />
    <line x1="8" y1="9.75" x2="8" y2="11.25" />
  </>,
  eye: <>
    <path d="M2 8 C3.4 5.2 5.6 3.75 8 3.75 C10.4 3.75 12.6 5.2 14 8 C12.6 10.8 10.4 12.25 8 12.25 C5.6 12.25 3.4 10.8 2 8 Z" />
    <circle cx="8" cy="8" r="2.25" />
  </>,
  "eye-off": <>
    <path d="M6.872 3.86 C7.241 3.787 7.618 3.75 8 3.75 C10.4 3.75 12.6 5.2 14 8 C13.671 8.658 13.298 9.241 12.889 9.748 M9.128 12.14 C8.759 12.213 8.382 12.25 8 12.25 C5.6 12.25 3.4 10.8 2 8 C2.329 7.342 2.702 6.759 3.111 6.252" />
    <path d="M7.391 10.166 A2.25 2.25 0 0 1 5.834 8.609 M8.609 5.834 A2.25 2.25 0 0 1 10.166 7.391" />
    <line x1="2.75" y1="2.75" x2="13.25" y2="13.25" />
  </>,
};

export function LoginFieldIcon({ name, className }: { name: keyof typeof shapes; className?: string }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.333" strokeLinecap="round" strokeLinejoin="round" className={className}>{shapes[name]}</svg>;
}
