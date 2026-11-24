import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { DatabaseInspectionRepository, InspectionReadSession } from '../ports/database-inspection.js';
import { numericRows } from './pg-values.js';

export interface InspectionSqlite {
    query(statement: string): { all(...bindings: (string | number)[]): Record<string, unknown>[]; get(...bindings: (string | number)[]): unknown };
}
function inspectionPage(records: Record<string, unknown>[], offset: number, includeTotal: boolean) {
    if (!includeTotal) return { rows: records };
    return {
        rows: records.map(({ _matched_rows, ...row }) => row),
        total: records.length ? Number(records[0]!._matched_rows) : offset === 0 ? 0 : undefined,
    };
}
const escapeLike = (value: string) => '%' + value.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_') + '%';
const quoted = (value: string) => '"' + value.replaceAll('"', '""') + '"';
export class ReadonlyDatabaseInspectionRepository implements DatabaseInspectionRepository {
    constructor(private readonly pool: Pool, private readonly upstream: InspectionSqlite) {}
    async read<T>(store: 'platform' | 'upstream', run: (session: InspectionReadSession) => Promise<T>): Promise<T> {
        if (store === 'upstream') {
            return run({
                exists: async table => !!this.upstream.query('SELECT 1 FROM sqlite_master WHERE name=? AND type=?').get(table, 'table'),
                page: async (table, filter, offset, limit, includeTotal) => {
                    const where = filter.field && filter.value ? ` WHERE LOWER(CAST(${quoted(filter.field)} AS TEXT)) LIKE LOWER(?) ESCAPE '!'` : '';
                    const count = includeTotal ? ',count(*) OVER() AS _matched_rows' : '';
                    const order = [...(table.sort ? [quoted(table.sort.field) + ' ' + table.sort.direction + ' NULLS LAST'] : []), ...table.order.map(quoted)];
                    const records = this.upstream.query(`SELECT ${table.columns.map(quoted).join(',')}${count} FROM ${quoted(table.id)}${where} ORDER BY ${order.join(',')} LIMIT ? OFFSET ?`).all(...(where ? [escapeLike(filter.value)] : []), limit, offset);
                    return inspectionPage(records, offset, includeTotal);
                },
            });
        }
        const client = await this.pool.connect();
        const db = drizzle({ client });
        try {
            await client.query('BEGIN READ ONLY');
            const result = await run({
                exists: async table => (await db.execute(sql`SELECT 1 FROM information_schema.tables WHERE table_schema=${table.startsWith('gw_') ? 'public' : 'platform'} AND table_name=${table}`)).rows.length > 0,
                page: async (table, filter, offset, limit, includeTotal) => {
                    const name = sql`${sql.identifier(table.id.startsWith('gw_') ? 'public' : 'platform')}.${sql.identifier(table.id)}`;
                    const where = filter.field && filter.value ? sql` WHERE LOWER(CAST(${sql.identifier(filter.field)} AS TEXT)) LIKE LOWER(${escapeLike(filter.value)}) ESCAPE '!'` : sql``;
                    const count = includeTotal ? sql`,count(*) OVER() AS _matched_rows` : sql``;
                    const order = [...(table.sort ? [sql`${sql.identifier(table.sort.field)} ${sql.raw(table.sort.direction)} NULLS LAST`] : []), ...table.order.map(c => sql.identifier(c))];
                    const records = numericRows(await db.execute(sql`SELECT ${sql.join(table.columns.map(c => sql.identifier(c)), sql`, `)}${count} FROM ${name}${where} ORDER BY ${sql.join(order, sql`, `)} LIMIT ${limit} OFFSET ${offset}`));
                    return inspectionPage(records, offset, includeTotal);
                },
            });
            await client.query('COMMIT');
            return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
    }
}
