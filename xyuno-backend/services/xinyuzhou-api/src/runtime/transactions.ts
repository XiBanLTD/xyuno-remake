import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
// Transaction-bound composition for compatibility entry points.
import { BusinessError, requireValue } from '../api/errors.js';
import { runMutation, MutationError, fingerprint } from '../business/idempotency/mutation.js';
import { PgIdempotencyRepository } from '../data/repositories/idempotency.js';
export { fingerprint };
export async function mutation<T>(db: Database, account: {
    id: string;
}, key: unknown, request: unknown, fn: (client: PoolClient) => Promise<T>) {
    try {
        return await runMutation({
            run: operation => db.transaction(c => operation({
                idempotency: new PgIdempotencyRepository(c),
                perform: () => fn(c),
            })),
        }, account.id, key, request);
    }
    catch (error) {
        if (error instanceof MutationError)
            throw new BusinessError(error.code === 'idempotency_conflict' ? 409 : 400, error.code, error.message);
        throw error;
    }
}
export function pagination(search: {
    get(key: string): string | null;
}) {
    const limit = Number(search.get('limit') || 30);
    requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', 'limit must be 1–100');
    const cursor = search.get('cursor') || '';
    requireValue(cursor.length <= 160, 'invalid_pagination', 'Invalid cursor');
    return { limit, cursor };
}
export function page<T extends {
    id: string;
}>(rows: T[], limit: number) {
    const more = rows.length > limit, items = rows.slice(0, limit);
    return { items, next_cursor: more ? items.at(-1)!.id : null };
}
