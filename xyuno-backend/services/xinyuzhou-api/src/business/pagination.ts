import { requireValue } from './rules.js';
export function page<T extends {
    id: string;
}>(rows: T[], limit: number) { const items = rows.slice(0, limit); return { items, next_cursor: rows.length > limit ? items.at(-1)?.id : null }; }
/**
 * Optional `limit`/`cursor` of the growing collections (PG13). A missing or empty value takes the default; anything else must be a plain
 * decimal limit within 1..max and a cursor of at most 160 characters. The cursor is the id of a boundary row, never a timestamp.
 */
export function boundedPaging(limit: string | null | undefined, cursor: string | null | undefined, bounds: { limit: number; max: number }) {
    let size = bounds.limit;
    if (limit) {
        size = /^\d{1,6}$/.test(limit) ? Number(limit) : 0;
        requireValue(size >= 1 && size <= bounds.max, 'invalid_pagination', `limit must be 1–${bounds.max}`);
    }
    requireValue(!cursor || cursor.length <= 160, 'invalid_pagination', 'Invalid cursor');
    return { limit: size, cursor: cursor || null };
}
export interface BoundedPaging { limit: number; cursor: string | null }
/** Rows read in the collection's own order with one extra row. The next page continues after the last returned id. */
export function forwardPage<T extends { id: string }>(rows: T[], limit: number) {
    const items = rows.slice(0, limit), hasMore = rows.length > limit;
    return { items, has_more: hasMore, next_cursor: hasMore ? items[items.length - 1].id : null };
}
/** Rows read newest first with one extra row. Items come back oldest first; the next page ends before the first returned id. */
export function tailPage<T extends { id: string }>(rows: T[], limit: number) {
    const items = rows.slice(0, limit).reverse(), hasMore = rows.length > limit;
    return { items, has_more: hasMore, next_cursor: hasMore ? items[0].id : null };
}
