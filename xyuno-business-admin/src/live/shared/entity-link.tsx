import { cloneElement, type ReactElement, type ReactNode } from 'react';

// Domains supply an already-authorized destination; historical IDs remain plain text.
export function EntityLink({ value, empty = '—', link, fallback }: { value: ReactNode; empty?: string; link?: ReactElement<{ children?: ReactNode; className?: string }>; fallback?: ReactElement<{ children?: ReactNode }> }) {
  const missing = value == null || (typeof value === 'string' && !value.trim());
  if (missing) return <span>{empty}</span>;
  return link ? cloneElement(link, { className: link.props.className ?? 'text-primary underline [overflow-wrap:anywhere]' }, value) : fallback ? cloneElement(fallback, {}, value) : <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>;
}
