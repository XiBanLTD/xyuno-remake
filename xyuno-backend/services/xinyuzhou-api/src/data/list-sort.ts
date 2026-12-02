import {sql, type SQL} from 'drizzle-orm';
import type {ListSort} from '../business/ports/list-sort.js';

/** Key and ID are trusted SQL expressions. Cursor values are bound as parameters. */
export function orderedSql(order:ListSort, key:SQL, id:SQL) {
    const dir = order.direction === 'asc' ? sql`ASC` : sql`DESC`;
    const op = order.direction === 'asc' ? sql`>` : sql`<`;
    const after = order.after;
    const seek = !after ? sql`true` : after.value === null
        ? sql`(${key} IS NULL AND ${id} ${op} ${after.id})`
        : sql`(${key} IS NULL OR (${key}, ${id}) ${op} (${after.value}, ${after.id}))`;
    return {value:sql<string|null>`(${key})::text`,seek,keys:[sql`${key} ${dir} NULLS LAST`,sql`${id} ${dir}`]};
}
