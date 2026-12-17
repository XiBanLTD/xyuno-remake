import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function DetailFields({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn('@container grid min-w-0 text-start text-sm leading-5', className)}>{children}</dl>;
}

export function DetailField({ label, children }: { label: ReactNode; children: ReactNode }) {
  const empty = children == null || (typeof children === 'string' && children.trim() === '');
  return <div className="grid min-w-0 gap-x-2.5 gap-y-1 border-b py-2 last:border-b-0 @[20rem]:grid-cols-[min(34%,8rem)_minmax(0,1fr)] @[20rem]:items-baseline">
    <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{label}</dt>
    <dd className="m-0 min-w-0 whitespace-pre-wrap text-start [overflow-wrap:anywhere]">{empty ? '—' : children}</dd>
  </div>;
}
