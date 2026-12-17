import { useBackSearch } from '../../shared/back-link';
import { Link } from '@tanstack/react-router';
import { EntityLink } from '../../shared/entity-link';

export function UserReference({ id, tenantId, canOpen, empty = '无关联用户', backLabel, text }: { id: string; tenantId?: string; canOpen: boolean; empty?: string; backLabel?: string; text?: string }) {
  const back = useBackSearch(backLabel ?? '');
  return <EntityLink value={id ? (text || id) : id} empty={empty} link={canOpen ? <Link to="/$module" params={{ module: 'accounts' }} search={{ record: id, ...(tenantId ? { tenant_id: tenantId } : {}), ...(backLabel ? back : {}) }} /> : undefined} />;
}
