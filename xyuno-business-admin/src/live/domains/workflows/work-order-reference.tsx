import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { EntityLink } from '../../shared/entity-link';

export function WorkOrderReference({ id, queue, children, className }: { id: string; queue?: string; children: ReactNode; className?: string }) {
  return <EntityLink value={children} fallback={className ? <div className={className} /> : undefined} link={id.trim() ? <Link to="/$module" params={{ module: 'work-orders' }} search={{ ...(queue ? { queue } : {}), record: id }} className={className ? `${className} hover:bg-muted/50 focus-visible:outline-primary` : undefined} /> : undefined} />;
}
