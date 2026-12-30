import { migrateConnection } from '../migrations/runner.js';
import { and, asc, eq, getTableColumns, gt, inArray, or, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { withOrm } from '../orm.js';
import { accounts, sharedWorks, productSafety, productEvents, productRelations, productPosts, dashboardPresence } from '../schema/tables.js';
import type { ProductCoreRepository, ProductCoreUnitOfWork, AccountAccess, AccessState, DurableEvent, ProductPublication, ProductPost, SafetyRow } from '../../business/ports/product-core.js';
export class PgProductCoreRepository implements ProductCoreRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private async run<T extends Record<string, unknown>>(statement: SQL) {
        if (this.connection instanceof Database) {
            const client = await this.connection.connect();
            try {
                return pgResult(await drizzle({ client }).execute<T>(statement));
            }
            catch (error) {
                throw databaseError(error, 'query');
            }
            finally {
                client.release();
            }
        }
        return pgResult(await drizzle({ client: this.connection }).execute<T>(statement));
    }
    async migrate(schema: string) { await this.run(sql `SELECT pg_advisory_xact_lock(hashtextextended(${schema + ':product-schema'},0))`); await migrateConnection(this.connection, 'product', schema); }
    async account(id: string) { return withOrm(this.connection,async orm=>(await orm.select({id:accounts.id,tenant_id:accounts.tenant_id,display:accounts.display,product_status:accounts.product_status}).from(accounts).where(and(eq(accounts.id,id),eq(accounts.product_status,'active'))))[0]); }
    async access(id: string) { return withOrm(this.connection,async orm=>(await orm.select({product_status:accounts.product_status,age:productSafety.age,youth_enabled:sql<boolean>`COALESCE(${productSafety.youth_enabled},false)`}).from(accounts).leftJoin(productSafety,eq(productSafety.account_id,accounts.id)).where(eq(accounts.id,id)))[0]); }
    async lockEventOrder() { await this.run(sql `SELECT pg_advisory_xact_lock(hashtextextended(${'product:event-order'},0))`); }
    async appendEvent(accountId: string, kind: string, resourceId: string, payload: string | undefined) { return withOrm(this.connection,async orm=>(await orm.insert(productEvents).values({account_id:accountId,kind,resource_id:resourceId,payload:sql`${payload}`}).returning({seq:productEvents.seq}))[0].seq); }
    async notify(channel: string, accountId: string) { await this.run(sql `SELECT pg_notify(${channel},${accountId})`); }
    async events(accountId: string, after: string | number) { return withOrm(this.connection,orm=>orm.select({seq:productEvents.seq,kind:productEvents.kind,resource_id:productEvents.resource_id,payload:productEvents.payload,created_at:productEvents.created_at}).from(productEvents).where(and(eq(productEvents.account_id,accountId),gt(productEvents.seq,sql`${after}`))).orderBy(asc(productEvents.seq)).limit(100)); }
    async blocked(first: string, second: string) { return withOrm(this.connection,async orm=>(await orm.select({one:sql<number>`1`}).from(productRelations).where(and(eq(productRelations.kind,'block'),or(and(eq(productRelations.account_id,first),eq(productRelations.target_id,second)),and(eq(productRelations.account_id,second),eq(productRelations.target_id,first)))))).length>0); }
    async lockContactPair(key: string) { await this.run(sql `SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`); }
    async publication(id: unknown, accountId: string, metadataOnly: boolean) {
        return withOrm(this.connection, async orm => (await orm.select(metadataOnly
            ? {id:sharedWorks.id,account_id:sharedWorks.account_id,kind:sharedWorks.kind,age_rating:sharedWorks.age_rating,moderation_status:sharedWorks.moderation_status}
            : {...getTableColumns(sharedWorks),author_name:sql<string|null>`COALESCE(${sharedWorks.author_name},${accounts.display}->>'name')`})
            .from(sharedWorks).innerJoin(accounts,eq(accounts.id,sharedWorks.account_id))
            .where(and(eq(sharedWorks.id,sql`${sql.param(id)}`),eq(accounts.product_status,'active'),or(eq(sharedWorks.account_id,accountId),and(inArray(sharedWorks.visibility,['public','unlisted']),eq(sharedWorks.moderation_status,'approved'))))))[0]);
    }
    async post(id: string) { return withOrm(this.connection,async orm=>(await orm.select(getTableColumns(productPosts)).from(productPosts).innerJoin(accounts,eq(accounts.id,productPosts.account_id)).where(and(eq(productPosts.id,id),eq(productPosts.status,'active'),eq(accounts.product_status,'active'))))[0]); }
    async friends(first: string, second: string) { return withOrm(this.connection,async orm=>(await orm.select({one:sql<number>`1`}).from(productRelations).where(and(eq(productRelations.kind,'friend_request'),eq(productRelations.status,'accepted'),or(and(eq(productRelations.account_id,first),eq(productRelations.target_id,second)),and(eq(productRelations.account_id,second),eq(productRelations.target_id,first)))))).length>0); }
    async lockSafety(accountId: string) { return withOrm(this.connection,async orm=>(await orm.select().from(productSafety).where(eq(productSafety.account_id,accountId)).for('update'))[0]); }
    async failedPin(accountId: string) {
        await withOrm(this.connection,orm=>orm.update(productSafety).set({
            attempts:sql`CASE WHEN ${productSafety.locked_until}<=now() THEN 1 ELSE ${productSafety.attempts}+1 END`,
            locked_until:sql`CASE WHEN (CASE WHEN ${productSafety.locked_until}<=now() THEN 0 ELSE ${productSafety.attempts} END)+1>=5 THEN now()+interval '15 minutes' ELSE NULL END`,
        }).where(eq(productSafety.account_id,accountId)));
    }
    async resetPinAttempts(accountId: string) { await withOrm(this.connection,orm=>orm.update(productSafety).set({attempts:0,locked_until:null}).where(eq(productSafety.account_id,accountId))); }
    async saveSafety(accountId: string, age: unknown, youth: unknown, pinHash: string | null) { return withOrm(this.connection,async orm=>(await orm.insert(productSafety).values({account_id:accountId,age:sql`${sql.param(age)}`,youth_enabled:sql`${sql.param(youth)}`,pin_hash:pinHash}).onConflictDoUpdate({target:productSafety.account_id,set:{age:sql`${sql.param(age)}`,youth_enabled:sql`${sql.param(youth)}`,pin_hash:pinHash,attempts:0,locked_until:null,updated_at:sql`now()`}}).returning())[0]); }
    async samplePresence() {
        // One statement timestamps and commits every scope together, including the empty global sample.
        await this.run(sql`
            WITH activity AS (
                SELECT tenant_id, count(*) FILTER (WHERE kind='login') AS logins,
                    count(*) FILTER (WHERE kind='guest') AS guests, count(*) FILTER (WHERE active_session) AS sessions,
                    count(*) FILTER (WHERE voice_playing) AS voices, 0 AS tasks
                FROM dashboard_presence WHERE last_seen_at > now() - interval '90 seconds' GROUP BY tenant_id
                UNION ALL
                SELECT a.tenant_id, 0, 0, 0, 0, count(*)
                FROM generation_jobs j JOIN accounts a ON a.id=j.account_id
                WHERE j.status IN ('pending','running') GROUP BY a.tenant_id
                UNION ALL
                SELECT DISTINCT tenant_id, 0, 0, 0, 0, 0 FROM accounts
            )
            INSERT INTO dashboard_online_snapshots
                (id, tenant_id, logged_in_count, guest_count, active_sessions, voice_playing, running_tasks)
            SELECT 'online2_' || gen_random_uuid()::text, nullif(tenant_id,''),
                coalesce(sum(logins),0), coalesce(sum(guests),0), coalesce(sum(sessions),0),
                coalesce(sum(voices),0), coalesce(sum(tasks),0)
            FROM activity WHERE tenant_id IS DISTINCT FROM 'local-board-demo'
            GROUP BY GROUPING SETS ((tenant_id), ())
            HAVING GROUPING(tenant_id)=1 OR nullif(tenant_id,'') IS NOT NULL`);
    }
    async eventCursor(accountId: string) { return withOrm(this.connection,async orm=>(await orm.select({seq:sql<string>`COALESCE(max(${productEvents.seq}),0)::text`}).from(productEvents).where(eq(productEvents.account_id,accountId)))[0].seq); }
    async heartbeatPresence(accountId: string, tenant: string | null, active: boolean) { await withOrm(this.connection,orm=>orm.insert(dashboardPresence).values({presence_id:'account:'+accountId,account_id:accountId,tenant_id:tenant,kind:'login',active_session:active,last_seen_at:sql`now()`}).onConflictDoUpdate({target:dashboardPresence.presence_id,set:{tenant_id:tenant,active_session:active,last_seen_at:sql`now()`}})); }
}
export class PgProductCoreUnitOfWork implements ProductCoreUnitOfWork {
    readonly repository: PgProductCoreRepository;
    constructor(private readonly db: Database) { this.repository = new PgProductCoreRepository(db); }
    transaction<T>(run: (repository: ProductCoreRepository) => Promise<T>) { return this.db.transaction(client => run(new PgProductCoreRepository(client))); }
    migrate() { return this.db.transaction(client => new PgProductCoreRepository(client).migrate(this.db.schema)); }
}
