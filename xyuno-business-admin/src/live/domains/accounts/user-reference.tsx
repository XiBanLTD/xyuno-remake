import { Link } from '@tanstack/react-router';
import { EntityLink } from '../../shared/entity-link';

export function UserReference({ id, tenantId, canOpen, empty = '无关联用户' }: { id: string; tenantId?: string; canOpen: boolean; empty?: string }) {
  return <EntityLink value={id} empty={empty} link={canOpen ? <Link to="/$module" params={{ module: 'accounts' }} search={{ record: id, ...(tenantId ? { tenant_id: tenantId } : {}) }} /> : undefined} />;
}
