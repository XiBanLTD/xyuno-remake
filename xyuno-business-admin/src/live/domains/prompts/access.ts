import type { Row } from '../../infra/api';

/** Prompt management: platform superadmin, a valid tenant dealer, or a tenant admin granted product.prompt.manage. */
export function canManagePrompts(profile: Row) {
  if (profile.role === 'superadmin') return true;
  const tenant = profile.tenant_id || profile.id;
  const hasTenant = typeof tenant === 'string' && !!tenant;
  return hasTenant && (profile.role === 'dealer' || profile.role === 'admin' && [profile.permissions, profile.capabilities].some(value => Array.isArray(value) && value.includes('product.prompt.manage')));
}
