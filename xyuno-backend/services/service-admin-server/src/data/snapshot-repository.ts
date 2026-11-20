import { parseLegacyJson } from '../infrastructure/legacy-json.js';
import type { SnapshotRepository, CloudSnapshot } from '../ports/catalog.js';
import { ManagementFailure } from '../business/errors.js';
/** Structural Bun SQLite connection, opened read-only by the composition root. */
export interface SnapshotDatabase {
    query(sql: string): {
        get(...bindings: string[]): unknown;
    };
}
export class SqliteSnapshotRepository implements SnapshotRepository {
    constructor(private readonly database: SnapshotDatabase, private readonly namespace: string) { }
    async get(kind: string, identity: string): Promise<CloudSnapshot | null> {
        const row = this.database.query('SELECT data,checked_at FROM cloud_snapshots WHERE namespace=? AND kind=? AND identity=?').get(this.namespace, kind, identity) as {
            data: string;
            checked_at: string;
        } | null;
        if (!row)
            return null;
        let data: unknown;
        try {
            data = parseLegacyJson(row.data);
        }
        catch {
            throw new ManagementFailure('invalid', '请求格式不正确。');
        }
        if (!data || typeof data !== 'object' || Array.isArray(data))
            throw new ManagementFailure('invalid', '请求格式不正确。');
        return { data: data as Record<string, unknown>, checked_at: row.checked_at };
    }
}
