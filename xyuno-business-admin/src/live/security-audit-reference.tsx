import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { EntityLink } from './shared/entity-link';

export function AuditReference({ id, tab, children, className, ariaLabel, fallbackClassName }: { id: string; tab: 'card' | 'conversation'; children: ReactNode; className?: string; ariaLabel?: string; fallbackClassName?: string }) {
  return <EntityLink value={children} fallback={fallbackClassName ? <div className={fallbackClassName} /> : undefined} link={id.trim() ? <Link to="/$module" params={{ module: 'content-audits' }} search={{ tab, record_id: id }} className={className} aria-label={ariaLabel} /> : undefined} />;
}
