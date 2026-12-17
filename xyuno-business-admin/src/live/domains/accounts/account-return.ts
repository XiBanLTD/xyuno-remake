const accountFilterKeys = new Set(['q','status','statuses','missing','beta','account_type','view','sort','cursor','limit','page','size','date_from','date_to','model','channel']);
export function accountReturnFilters(query: Record<string,unknown>): Record<string,string> {
  return Object.fromEntries(Object.entries(query).filter(([key,value])=>accountFilterKeys.has(key) && typeof value === 'string')) as Record<string,string>;
}
export function accountReturnSearch(query: Record<string,string>): Record<string,string> {
  let saved: Record<string,string> = {};
  if (query.return_account_query) {
    try {
      const parsed: unknown = JSON.parse(query.return_account_query);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = accountReturnFilters(parsed as Record<string,unknown>);
    } catch { /* Invalid context still opens the exact account. */ }
  }
  return {...saved, record:query.return_account_id,tenant_id:query.return_account_tenant};
}
