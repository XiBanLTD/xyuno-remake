import { installModelPriceBindings } from '../model-sync.js';
import type { ListSort } from '../../business/ports/list-sort.js';
import { orderedSql } from '../list-sort.js';
import { accounts } from '../schema/tables.js';
import { withOrm } from '../orm.js';
import { migrateConnection } from '../migrations/runner.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import type { BillingOwner, BillingValue, BillingWallet, BillingOutcome, BillingRepository, BillingUnit, PriceInput } from '../../business/ports/billing.js';
export function billingSchema(schema: string) { if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
    throw new Error('Invalid billing schema'); return schema; }
const statement = (source: string, values: readonly unknown[] = []) => sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw(''));
function outcome(value: BillingValue): BillingOutcome { return { value, ...(value?.ok === false ? { failure: { kind: value.http === 402 ? 'payment_required' as const : value.http === 409 ? 'conflict' as const : 'invalid' as const, code: String(value.code) } } : {}) }; }
export class PgBillingRepository implements BillingRepository {
    constructor(private readonly connection: Database | PoolClient, readonly schema: string) { billingSchema(schema); }
    private async run<T extends Record<string, unknown>>(query: SQL) { if (this.connection instanceof Database) {
        const client = await this.connection.connect();
        try {
            return pgResult(await drizzle({ client }).execute<T>(query));
        }
        catch (error) {
            throw databaseError(error, 'query');
        }
        finally {
            client.release();
        }
    } return pgResult(await drizzle({ client: this.connection }).execute<T>(query)); }
    async owner(id: string): Promise<BillingOwner | undefined> {
        const row = await withOrm(this.connection, async orm => (await orm.select({ tenant_id: accounts.tenant_id, upstream_user_id: accounts.upstream_user_id }).from(accounts).where(sql`${accounts.id}=${id}`))[0]);
        return row?.upstream_user_id ? [row.tenant_id, row.upstream_user_id] : undefined;
    }
    async wallet(owner: BillingOwner) { return (await this.run<{
        value: BillingWallet;
    }>(statement(`SELECT ${this.schema}.wallet_view($1,$2) value`, owner))).rows[0].value; }
    async entries(owner: BillingOwner, cursor: unknown, limit: number, order?: ListSort,kinds='',entryId?:string) {
        if (entryId !== undefined) return (await this.run<{value:BillingValue}>(statement(`SELECT to_jsonb(e) value FROM ${this.schema}.entries e WHERE tenant_id=$1 AND user_id=$2 AND id=$3::bigint`, [...owner,entryId]))).rows.map(row=>row.value);
        if (order) {
            const parts = orderedSql(order,sql`e.${sql.identifier(order.field)}`,sql`e.id`);
            const result = await this.run<{value:BillingValue}>(sql`SELECT to_jsonb(e) || jsonb_build_object('sort_value',${parts.value},'sort_id',e.id::text) AS value
                FROM ${sql.identifier(this.schema)}.entries e WHERE tenant_id=${owner[0]} AND user_id=${owner[1]} AND (${kinds}='' OR kind=ANY(string_to_array(${kinds},','))) AND ${parts.seek}
                ORDER BY ${sql.join(parts.keys,sql`, `)} LIMIT ${limit}`);
            return result.rows.map(row=>row.value);
        }
        return (await this.run<{
        value: BillingValue;
    }>(statement(`SELECT to_jsonb(e) value FROM ${this.schema}.entries e WHERE tenant_id=$1 AND user_id=$2 AND ($3::bigint IS NULL OR id<$3::bigint) AND ($5='' OR kind=ANY(string_to_array($5,','))) ORDER BY id DESC LIMIT $4`, [...owner, cursor, limit,kinds]))).rows.map(row => row.value); }
    async adjust(owner: BillingOwner, operation: unknown, amount: number, reason: unknown, metadata: string) { return outcome((await this.run<{
        value: BillingValue;
    }>(statement(`SELECT ${this.schema}.adjust($1,$2,$3,$4::bigint,$5,$6::jsonb) value`, [...owner, operation, amount, reason, metadata]))).rows[0].value); }
    async prices() { return (await this.run<{
        value: BillingValue;
    }>(sql.raw(`SELECT to_jsonb(p) value FROM ${this.schema}.prices p ORDER BY model`))).rows.map(row => row.value); }
    async lockPrice(model: string) { await this.run(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${this.schema}:price:${model}`])); }
    async priceRevision(model: string) { return (await this.run<{
        revision: number;
    }>(statement(`SELECT revision FROM ${this.schema}.prices WHERE model=$1 FOR UPDATE`, [model]))).rows[0]?.revision; }
    async savePrice(p: PriceInput) {
        return (await this.run<{
            value: BillingValue;
        }>(statement(`INSERT INTO ${this.schema}.prices AS p(model,mode,enabled,unit_price,input_price,output_price,max_charge,revision,updated_by)
 VALUES($1,$2,$3,$4,$5,$6,$7,1,$8) ON CONFLICT(model) DO UPDATE SET mode=EXCLUDED.mode,enabled=EXCLUDED.enabled,
 unit_price=EXCLUDED.unit_price,input_price=EXCLUDED.input_price,output_price=EXCLUDED.output_price,max_charge=EXCLUDED.max_charge,
 revision=p.revision+1,updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING to_jsonb(p) value`, [p.model, p.mode, p.enabled, p.unit_price, p.input_price, p.output_price, p.max_charge, p.actor]))).rows[0].value;
    }
    async reconcile() { return outcome((await this.run<{
        value: BillingValue;
    }>(sql.raw(`SELECT ${this.schema}.reconcile() value`))).rows[0].value); }
    async migrate() { await this.run(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${this.schema}:billing-schema`])); await this.run(sql.raw(`CREATE SCHEMA IF NOT EXISTS ${this.schema}`)); await migrateConnection(this.connection, 'billing', this.schema); }
}
export class PgBillingUnit implements BillingUnit {
    readonly read: PgBillingRepository;
    constructor(private readonly db: Database, private readonly schema: string) { this.read = new PgBillingRepository(db, schema); }
    transaction<T>(run: (repository: BillingRepository) => Promise<T>) { return this.db.transaction(client => run(new PgBillingRepository(client, this.schema))); }
    migrate() { return this.db.transaction(async client => { await new PgBillingRepository(client, this.schema).migrate(); await installModelPriceBindings(client, this.db.schema); }); }
}
