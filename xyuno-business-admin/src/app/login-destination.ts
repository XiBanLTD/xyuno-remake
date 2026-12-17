export function preserveLoginDestination(version: 'v0' | 'v1', pathname: string, search: Record<string, unknown>) {
  const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  return version === 'v1' && (pathname === '/user-safety' && nonempty(search.account_id) && nonempty(search.tenant_id) || pathname === '/accounts' && nonempty(search.record) && nonempty(search.tenant_id)) || version === 'v1' && pathname === '/content-audits' && (nonempty(search.record_id) || search.tab === 'risk' && (nonempty(search.audit_record_id) || nonempty(search.risk_review_id))) || pathname === '/service-connections' || version === 'v1' && pathname === '/system-models' && search.view === 'access' && typeof search.model === 'string' && search.model.trim().length > 0;
}
