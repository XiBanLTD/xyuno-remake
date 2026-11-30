import { bigint, integer, jsonb, pgSchema, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import type { TaxonomyOperation, TaxonomyTerm } from '../../business/ports/taxonomy.js';
const taxonomy = pgSchema('business_taxonomy');
export const productTaxonomy = taxonomy.table('product_taxonomy', {
    id: text().primaryKey(),
    document: jsonb().$type<TaxonomyTerm>().notNull(),
});
export const productTaxonomyOperations = taxonomy.table('product_taxonomy_operations', {
    actor_id: text().notNull(), operation_id: text().notNull(), result: jsonb().$type<TaxonomyOperation>().notNull(),
}, table => [primaryKey({ columns: [table.actor_id, table.operation_id] })]);
export const productTaxonomyAudit = taxonomy.table('product_taxonomy_audit', {
    id: bigint({ mode: 'number' }).primaryKey().generatedByDefaultAsIdentity(), actor_id: text().notNull(), action: text().notNull(),
    term_id: text().notNull(), revision: integer().notNull(), before_document: jsonb().$type<TaxonomyTerm>(), after_document: jsonb().$type<TaxonomyTerm>().notNull(),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
