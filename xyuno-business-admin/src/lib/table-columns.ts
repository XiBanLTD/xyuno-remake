import { useTableColumns as useSharedTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";

// Defaults hide secondary detail fields; every remaining business column starts checked.
// Saved, explicit user choices take precedence. Reset returns to this page's defaults.
export const tableDefaultHidden: Record<string, readonly string[]> = {
  reviews: ['structured_bytes', 'referenced_asset_bytes', 'approved_at'],
  publications: ['structured_bytes', 'referenced_asset_bytes', 'revision'],
  creators: ['statement', 'approved_at'],
  reports: ['approved_at'],
  tickets: ['approved_at'],
  catalog: [], activities: [], participations: [], earnings: [], withdrawals: [],
  prices: ['max_charge'],
  accounts: ['xiaohongshu_id', 'registration_source', 'online_ms'],
  'registration-invites': ['share_text', 'policy_tenant_id', 'used_at'],
  'accounts.admins': [],
  'work-orders': ['approved_at'],
  'wallet-executions': ['reserved'],
  'wallet-ledger': [],
  'statistics-users': ['token_io', 'average', 'assets', 'last_request'],
  'model-prices': [],
  'system-models': ['distributed_pricing_ref'],
  'invite-policy-codes': [], 'invite-policy': [],
  'billing-requests': ['reserved', 'released'],
  'billing-request-tokens': [],
  prompts: ['owner'],
  'prompt-records-export': ['ip'],
  'prompt-records-send': ['ip', 'delivery'],
};

export function useTableColumns<T>(app: "business", tableId: string, columns: readonly DataColumn<T>[], defaults?: { hidden?: readonly string[] }) {
  return useSharedTableColumns(app, tableId, columns, defaults ?? { hidden: tableDefaultHidden[tableId.split(':')[0]] });
}
