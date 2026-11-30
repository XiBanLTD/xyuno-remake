import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Database } from '../database.js';
import type { TaxonomyOperation, TaxonomyRepository, TaxonomyStore, TaxonomyTerm } from '../../business/ports/taxonomy.js';

/** Platform terms are owned by the Business database; no tenant or Client fallback. */
export class PgTaxonomyRepository implements TaxonomyRepository {
    constructor(private readonly database: Database) {}
    async initialize() {
        const migration = readFileSync(new URL('../../../backend/migrations/0001-business-taxonomy.sql', import.meta.url), 'utf8');
        const checksum = createHash('sha256').update(migration).digest('hex');
        await this.database.transaction(async client => {
            const db = drizzle({ client });
            await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_taxonomy.migration'))`);
            await db.execute(sql`CREATE SCHEMA IF NOT EXISTS business_taxonomy`);
            await db.execute(sql`CREATE TABLE IF NOT EXISTS business_taxonomy.migrations(version integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
            const applied = (await db.execute(sql`SELECT checksum FROM business_taxonomy.migrations WHERE version=1`)).rows[0];
            if (applied) {
                if (applied.checksum !== checksum) throw new Error('Business taxonomy migration checksum mismatch');
                return;
            }
            await db.execute(sql`SET LOCAL search_path TO business_taxonomy`);
            await db.execute(sql.raw(migration));
            await db.execute(sql`INSERT INTO business_taxonomy.migrations(version,checksum) VALUES(1,${checksum})`);
        });
    }
    /** Preprovisioned runtime verifies the exact migration and grants without executing DDL. */
    async assertReady() {
        const migration = readFileSync(new URL('../../../backend/migrations/0001-business-taxonomy.sql', import.meta.url), 'utf8');
        const checksum = createHash('sha256').update(migration).digest('hex');
        const applied = await this.database.query<{version:number;checksum:string}>('SELECT version,checksum FROM business_taxonomy.migrations ORDER BY version');
        if (applied.rows.length !== 1 || applied.rows[0]?.version !== 1 || applied.rows[0].checksum !== checksum)
            throw Error('Business taxonomy migration is missing or incompatible');
        const {rows:[access]} = await this.database.query<{allowed:boolean}>(`SELECT
            has_schema_privilege('business_taxonomy','USAGE') AND
            has_table_privilege('business_taxonomy.product_taxonomy','SELECT') AND
            has_table_privilege('business_taxonomy.product_taxonomy','INSERT') AND
            has_table_privilege('business_taxonomy.product_taxonomy','UPDATE') AND
            has_table_privilege('business_taxonomy.product_taxonomy_operations','SELECT') AND
            has_table_privilege('business_taxonomy.product_taxonomy_operations','INSERT') AND
            has_table_privilege('business_taxonomy.product_taxonomy_audit','INSERT') AND
            has_sequence_privilege('business_taxonomy.product_taxonomy_audit_id_seq','USAGE') AS allowed`);
        if (!access?.allowed) throw Error('Business taxonomy runtime permissions are incomplete');
    }
    transaction<T>(write: boolean, run: (store: TaxonomyStore) => Promise<T>): Promise<T> {
        return this.database.transaction(async client => {
            const db = drizzle({ client });
            // Serialize namespace checks, revision, audit and idempotency across all instances.
            if (write) await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('business_taxonomy.product_taxonomy.write'))`);
            return run({
                list: async () => (await db.execute(sql`SELECT document FROM business_taxonomy.product_taxonomy ORDER BY id`)).rows.map(row => row.document as TaxonomyTerm),
                get: async id => (await db.execute(sql`SELECT document FROM business_taxonomy.product_taxonomy WHERE id=${id}`)).rows[0]?.document as TaxonomyTerm | undefined,
                put: async row => { await db.execute(sql`INSERT INTO business_taxonomy.product_taxonomy(id,document) VALUES(${row.id},${JSON.stringify(row)}::jsonb) ON CONFLICT(id) DO UPDATE SET document=excluded.document`); },
                operation: async (actor, key) => (await db.execute(sql`SELECT result FROM business_taxonomy.product_taxonomy_operations WHERE actor_id=${actor} AND operation_id=${key}`)).rows[0]?.result as TaxonomyOperation | undefined,
                saveOperation: async (actor, key, operation) => { await db.execute(sql`INSERT INTO business_taxonomy.product_taxonomy_operations(actor_id,operation_id,result) VALUES(${actor},${key},${JSON.stringify(operation)}::jsonb)`); },
                audit: async (actor, action, before, after) => { await db.execute(sql`INSERT INTO business_taxonomy.product_taxonomy_audit(actor_id,action,term_id,revision,before_document,after_document) VALUES(${actor},${action},${after.id},${after.revision},${before ? JSON.stringify(before) : null}::jsonb,${JSON.stringify(after)}::jsonb)`); },
            });
        }, { readOnlySnapshot: !write });
    }
}
