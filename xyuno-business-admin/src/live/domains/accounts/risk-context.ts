import { createContext } from 'react';
import type { Row } from '../../infra/api';
import type { FormSpec } from '../../shared/forms/model';
export const RiskSourceContext = createContext<Record<string,string> | undefined>(undefined);
export function suspensionRiskSource(query: Record<string,string> | undefined, role: unknown, version: string, spec: FormSpec, body: Row) {
  if (!query || role !== 'superadmin' || version !== 'v1' || spec.title !== '停用账号' || spec.method !== 'PATCH' || spec.path !== 'product/accounts/' + encodeURIComponent(query.record) || body.status !== 'suspended' || body.expected_status !== 'active') return undefined;
  if (!query.record || !query.tenant_id || !query.risk_review_id || !query.audit_record_id) return undefined;
  return {risk_review_id:query.risk_review_id,audit_record_id:query.audit_record_id,tenant_id:query.tenant_id};
}

export function canSuspendRiskAccount(query: Record<string,string> | undefined, row: Row, role: unknown, version: string) {
 return !!query && role === 'superadmin' && version === 'v1' && row.id === query.record && row.tenant_id === query.tenant_id && row.product_status === 'active';
}
