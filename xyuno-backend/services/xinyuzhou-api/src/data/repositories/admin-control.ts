import type { ControlListOrder } from '../../business/ports/admin-control.js';
import { and, asc, desc, eq, getTableColumns, isNull, or, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { capabilityPolicies as policies, businessActionLedger as ledger, generationJobs as jobs, accounts } from '../schema/tables.js';
import type { ControlRepository, ControlUnitOfWork, NewAction, PolicyValues } from '../../business/ports/admin-control.js';
import { migrateConnection } from '../migrations/runner.js';
export class PgControlRepository implements ControlRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    async migrate() { await migrateConnection(this.connection, 'control'); }
    effective(capability: string, tenant: string, app: string, configuration: string) {
        return withOrm(this.connection, async orm => orm.select().from(policies).where(and(eq(policies.capability_id, capability), or(isNull(policies.tenant_id), eq(policies.tenant_id, tenant)), or(isNull(policies.app_id), eq(policies.app_id, app)), or(isNull(policies.configuration_id), eq(policies.configuration_id, configuration))))
            .orderBy(desc(sql`(${policies.tenant_id} IS NOT NULL)::int+(${policies.app_id} IS NOT NULL)::int+(${policies.configuration_id} IS NOT NULL)::int`), desc(policies.updated_at)));
    }
    listPolicies(tenant: string | null) { return withOrm(this.connection, async orm => orm.select().from(policies).where(sql`(${tenant}::text IS NULL OR ${policies.tenant_id}=${tenant})`).orderBy(asc(policies.capability_id), asc(policies.scope_key))); }
    async lockPolicyWrites() { await withOrm(this.connection, async orm => orm.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'capability-policies'},0))`)); }
    findReplay(actionId: string) { return withOrm(this.connection, async orm => (await orm.select({ result: ledger.result, metadata: ledger.metadata }).from(ledger).where(eq(ledger.action_id, actionId)).for('update'))[0]); }
    lockPolicy(id: string) { return withOrm(this.connection, async orm => (await orm.select().from(policies).where(eq(policies.id, id)).for('update'))[0]); }
    findScope(key: string) { return withOrm(this.connection, async orm => (await orm.select({ id: policies.id }).from(policies).where(eq(policies.scope_key, key)))[0]); }
    savePolicy(v: PolicyValues, update: boolean) {
        const values = { capability_id: sql`${v.capability}`, scope_key: sql`${v.scopeKey}`, tenant_id: sql`${v.tenant}`, app_id: sql`${v.app}`, configuration_id: sql`${v.configuration}`, state: sql`${v.state}`, enabled: sql`${v.enabled}`, updated_by: sql`${v.actor}` };
        return withOrm(this.connection, async orm => (await (update
            ? orm.update(policies).set({ ...values, revision: sql`${policies.revision}+1`, updated_at: sql`now()` }).where(eq(policies.id, sql`${v.id}`)).returning()
            : orm.insert(policies).values({ id: sql`${v.id}`, ...values, revision: 0 }).returning()))[0]);
    }
    recordAction(v: NewAction) {
        return withOrm(this.connection, async orm => (await orm.insert(ledger).values({ id: v.id, action_id: v.action_id, action: v.action, capability_id: v.capability_id, actor_id: v.actor_id, actor_role: v.actor_role, account_id: v.account_id, tenant_id: v.tenant_id, app_id: v.app_id, api_path: v.api_path, source: v.source, task_id: v.task_id, request_id: v.request_id, provider: v.provider, status: v.status, result: sql`${v.result}`, metadata: sql`${v.metadata}` })
            .onConflictDoUpdate({ target: ledger.action_id, set: { status: sql`EXCLUDED.status`, result: sql`EXCLUDED.result`, metadata: sql`EXCLUDED.metadata`, updated_at: sql`now()` } }).returning())[0]);
    }
    async updateTaskActions(id: string, status: string, result: string | undefined, metadata: string) { await withOrm(this.connection, async orm => orm.update(ledger).set({ status, result: sql`${result}`, metadata: sql`${ledger.metadata}||${metadata}`, updated_at: sql`now()` }).where(eq(ledger.task_id, id))); }
    async updateNamedAction(id: string, status: string, result: string | undefined, metadata: string) { await withOrm(this.connection, async orm => orm.update(ledger).set({ status, result: sql`${result}`, metadata: sql`${ledger.metadata}||${metadata}`, updated_at: sql`now()` }).where(eq(ledger.action_id, id))); }
    taskKinds(tenant: string | null) {
        return withOrm(this.connection, async orm => (await orm.selectDistinct({kind: jobs.kind}).from(jobs)
            .innerJoin(accounts, eq(accounts.id, jobs.account_id))
            .where(tenant === null ? undefined : eq(accounts.tenant_id,tenant)).orderBy(jobs.kind)).map(row => row.kind));
    }
    listTasks(tenant: string | null, status: string, limit: number, offset?: number, order?: ControlListOrder, statuses?: string, kinds?: string) {
        const publicStatus = sql`CASE WHEN ${jobs.status}='pending' THEN 'queued' WHEN ${jobs.status} IN ('running','completed','failed','cancelled','expired') THEN ${jobs.status} ELSE 'unknown' END`;
        const field = order?.field === 'id' ? jobs.id : order?.field === 'kind' ? jobs.kind
            : order?.field === 'task_status' ? publicStatus
            : jobs.created_at;
        const primary = order?.direction === 'asc' ? asc(field) : desc(field);
        return withOrm(this.connection, async orm => {
            // Count and sort narrow identities, then read JSON payloads for the page.
            // Ledger identity preserves multiple action rows attached to one task.
            const page = orm.$with('task_page').as(orm.select({
                id: jobs.id, ledger_id: sql<string | null>`${ledger.id}`.as('ledger_id'),
                total: (offset === undefined ? sql`null` : sql`count(*) over()`).mapWith(Number).as('total'),
            }).from(jobs).leftJoin(ledger, eq(ledger.task_id, jobs.id)).innerJoin(accounts, eq(accounts.id, jobs.account_id))
                .where(sql`(${tenant}::text IS NULL OR ${accounts.tenant_id}=${tenant}) AND (${status}='' OR ${jobs.status}=${status} OR ${ledger.status}=${status}) AND ${statuses ? sql`${publicStatus} = ANY(string_to_array(${statuses}, ','))` : sql`true`} AND ${kinds ? sql`${jobs.kind} = ANY(string_to_array(${kinds}, ','))` : sql`true`}`)
                .orderBy(primary, desc(jobs.id), desc(ledger.id)).limit(limit).offset(offset ?? 0));
            return orm.with(page).select({ ...getTableColumns(jobs), action_id: ledger.action_id, total: page.total })
                .from(page).innerJoin(jobs, eq(jobs.id,page.id)).leftJoin(ledger,eq(ledger.id,page.ledger_id))
                .orderBy(primary,desc(jobs.id),desc(ledger.id));
        });
    }
    listActions(tenant: string | null, action: string, limit: number, offset?: number, order?: ControlListOrder, statuses?: string) {
        const field = order?.field === 'action_id' ? ledger.action_id : order?.field === 'action' ? ledger.action
            : order?.field === 'status' ? ledger.status : ledger.created_at;
        const primary = order?.direction === 'asc' ? asc(field) : desc(field);
        return withOrm(this.connection, async orm => {
            const page = orm.$with('action_page').as(orm.select({ id: ledger.id,
                total: (offset === undefined ? sql`null` : sql`count(*) over()`).mapWith(Number).as('total'),
            }).from(ledger).where(sql`(${tenant}::text IS NULL OR ${ledger.tenant_id}=${tenant}) AND (${action}='' OR ${ledger.action}=${action} OR ${ledger.capability_id}=${action}) AND ${statuses ? sql`${ledger.status} = ANY(string_to_array(${statuses}, ','))` : sql`true`}`)
                .orderBy(primary,desc(ledger.id)).limit(limit).offset(offset ?? 0));
            return orm.with(page).select({ ...getTableColumns(ledger), total: page.total })
                .from(page).innerJoin(ledger,eq(ledger.id,page.id)).orderBy(primary,desc(ledger.id));
        });
    }
}
export class PgControlUnitOfWork implements ControlUnitOfWork {
    readonly repository: PgControlRepository;
    constructor(private readonly database: Database) { this.repository = new PgControlRepository(database); }
    transaction<T>(operation: (repository: ControlRepository) => Promise<T>) { return this.database.transaction(client => operation(new PgControlRepository(client))); }
    migrate() { return this.database.transaction(client => new PgControlRepository(client).migrate()); }
}
