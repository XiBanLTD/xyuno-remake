import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { EntityLink } from '../../shared/entity-link';

export function ModelReference({ id, children, search = {} }: { id: string; children: ReactNode; search?: Record<string, string | undefined> }) {
  return <EntityLink value={id.trim() ? children : undefined} link={id.trim() ? <Link to="/$module" params={{ module: 'system-models' }} search={modelReferenceSearch(id, search)} /> : undefined} />;
}

export function modelReferenceSearch(id: string, search: Record<string, string | undefined> = {}) {
  const keys = ['date_from', 'date_to', 'tenant_id', 'user_id', 'user_name', 'channel', 'return_account_id', 'return_account_tenant'];
  return { ...Object.fromEntries(keys.filter(key => search[key]?.trim()).map(key => [key, search[key]!])), view: 'access', model: id };
}
