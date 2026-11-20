import { pgTable, text } from 'drizzle-orm/pg-core';
/** Write projection, not the schema authority (see tables.ts).
 * Identity is also used before product migration. Only these three columns were
 * named by the original INSERT; PostgreSQL must supply all other defaults that
 * exist at that migration stage, rather than Drizzle expanding optional columns.
 */
export const identityInsertAccounts = pgTable('accounts', {
    id: text().notNull(), tenant_id: text().notNull(), upstream_user_id: text().notNull(),
});
