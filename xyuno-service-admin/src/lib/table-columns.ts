import { useTableColumns as useSharedTableColumns, type DataColumn } from "@xinyuzhou/admin-ui";

// All unspecified fields in each table remain checked; optional details stay available.
export const tableDefaultHidden: Record<string, readonly string[]> = {
  dealers: ['id'], applications: ['version'], devices: ['assignment_version'],
  upstream: [], licenses: [], voices: ['can_delete'], bindings: ['id'],
  providers: ['id'], models: ['id'], capabilities: ['revision'],
  procurement: ['id'], 'supplier-costs': ['observed_at'],
  tasks: [], actions: [], sync: [], audit: [], 'admin-users': ['id'],
  // Database schemas are supplied by the server: show every allowed field by default.
  database: [],
};

export function useTableColumns<T>(app: "service", tableId: string, columns: readonly DataColumn<T>[]) {
  return useSharedTableColumns(app, tableId, columns, { hidden: tableDefaultHidden[tableId.split(':')[0]] });
}
