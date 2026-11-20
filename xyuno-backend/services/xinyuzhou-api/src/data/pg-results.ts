import pg from 'pg';
import type { QueryResult, QueryResultRow } from 'pg';
// Drizzle raw execute intentionally bypasses these pg parsers. Legacy SQL
// consumers depend on pg's Date/interval/array values, not the textual wire form.
const overridden = new Set<number>([pg.types.builtins.TIMESTAMPTZ, pg.types.builtins.TIMESTAMP, pg.types.builtins.DATE, pg.types.builtins.INTERVAL, 1231, 1115, 1185, 1187, 1182]);
export function pgResult<T extends QueryResultRow>(result: QueryResult<T>): QueryResult<T>;
export function pgResult<T extends QueryResultRow>(result: QueryResult<T>[]): QueryResult<T>[];
export function pgResult<T extends QueryResultRow>(result: QueryResult<T> | QueryResult<T>[]): QueryResult<T> | QueryResult<T>[] {
    if (Array.isArray(result)) {
        for (const item of result)
            pgResult(item);
        return result;
    }
    for (const field of result.fields) {
        if (!overridden.has(field.dataTypeID))
            continue;
        const parse = pg.types.getTypeParser(field.dataTypeID, 'text');
        for (const row of result.rows) {
            const value: unknown = Reflect.get(row, field.name);
            if (typeof value === 'string')
                Reflect.set(row, field.name, parse(value));
        }
    }
    return result;
}
