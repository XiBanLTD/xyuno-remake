import { sql, type SQL } from 'drizzle-orm';
import { cardFields } from '../../business/accounts/workspace-directory.js';
export function cardProjection(column: SQL) {
    return sql`(SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb) FROM jsonb_each(${column}) WHERE key IN (${sql.join(cardFields.map(key => sql`${key}`), sql`, `)}))`;
}
