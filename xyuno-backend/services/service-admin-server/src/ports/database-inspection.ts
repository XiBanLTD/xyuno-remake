export interface InspectionTable {
    id: string; columns: readonly string[]; order: readonly string[];
    sort?: {field: string; direction: 'asc'|'desc'};
}
export interface InspectionReadSession {
    exists(table: string): Promise<boolean>;
    page(table: InspectionTable, filter: { field: string; value: string; search?: { fields: readonly string[]; value: string } }, offset: number, limit: number, includeTotal: boolean): Promise<{ rows: Record<string, unknown>[]; total?: number }>;
}
export interface DatabaseInspectionRepository {
    read<T>(store: 'platform' | 'upstream', run: (session: InspectionReadSession) => Promise<T>): Promise<T>;
}
