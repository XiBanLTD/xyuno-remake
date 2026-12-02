import type {ListSort} from '../../business/ports/list-sort.js';
import {orderedSql} from '../list-sort.js';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { registrationInvites as invites, registrationInviteActions as actions, productInvitePolicies as policies } from '../schema/tables.js';
import type { InvitationsRepository, InvitationsUnit, InvitationListFilters, InvitationResponse } from '../../business/ports/invitations.js';
const visible = (tenant: string | null) => tenant === null ? undefined : or(isNull(invites.policy_tenant_id), inArray(invites.policy_tenant_id, [tenant, '*']));
const columns = { policy_tenant_id: invites.policy_tenant_id, share_text: invites.share_text, id: invites.id, code: invites.code, state: invites.state, used_by: invites.used_by, used_at: invites.used_at, created_at: invites.created_at, revision: invites.revision };
export function lockEnabledInvitePolicy(connection: Database | PoolClient, tenant: string) {
    return withOrm(connection, async orm => (await orm.select({ enabled: policies.enabled }).from(policies)
        .where(eq(policies.tenant_id, tenant)).for('share'))[0]?.enabled === true);
}
class PgInvitationsRepository implements InvitationsRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    list(appId: string, cursor: string | null, tenant: string | null, { policy, keyword, status }: InvitationListFilters, limit: number,order?:ListSort) {
        const displayState = sql`CASE WHEN ${invites.state}='deleted' THEN 'deleted' WHEN ${invites.used_by} IS NOT NULL THEN 'used' ELSE ${invites.state} END`;
        const key = order?.field === 'state' ? displayState : sql`${sql.identifier(order?.field ?? 'id')}`;
        const sorted=order && orderedSql(order,key,sql`${invites.id}`);
        const codeTerm = keyword.replaceAll('-', '').toLowerCase();
        const search = keyword ? or(
            codeTerm ? sql`strpos(lower(replace(${invites.code}, '-', '')), ${codeTerm}) > 0` : undefined,
            sql`strpos(lower(${invites.share_text}), lower(${keyword})) > 0`,
            sql`strpos(lower(${invites.used_by}), lower(${keyword})) > 0`,
        ) : undefined;
        const state = status ? inArray(displayState,status.split(',')) : undefined;
        const filter = and(eq(invites.app_id, appId), visible(tenant),
            policy === null ? undefined : eq(invites.policy_tenant_id, policy), search, state);
        return withOrm(this.connection, async orm => {
            const rows = await orm.select({...columns,...(sorted && {sort_value:sorted.value.as('sort_value')})}).from(invites)
                .where(and(filter, sorted?.seek ?? sql`(${cursor}::bigint IS NULL OR ${invites.id}<${cursor}::bigint)`))
                .orderBy(...(sorted?.keys ?? [desc(invites.id)])).limit(limit);
            const total = await orm.$count(invites, filter);
            return { rows, total };
        });
    }
    policies(tenant: string | null) {
        return withOrm(this.connection, async orm => orm.select({ tenant_id: policies.tenant_id }).from(policies)
            .where(and(eq(policies.enabled, true), tenant === null ? undefined : inArray(policies.tenant_id, [tenant, '*'])))
            .orderBy(asc(policies.tenant_id)));
    }
    policyEnabled(tenant: string) { return lockEnabledInvitePolicy(this.connection, tenant); }
    async lockAction(key: string) { await withOrm(this.connection, async orm => orm.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`)); }
    previous(actorId: string, requestId: string) { return withOrm(this.connection, async orm => (await orm.select().from(actions).where(and(eq(actions.actor_id, actorId), eq(actions.request_id, requestId))))[0]); }
    create(code: string, appId: string, actorId: string, policy: string, shareText: string | undefined) { return withOrm(this.connection, async orm => (await orm.insert(invites).values({ code, app_id: appId, created_by: actorId, policy_tenant_id: policy, share_text: shareText }).returning(columns))[0]); }
    lockInvite(id: string, appId: string, tenant: string | null) { return withOrm(this.connection, async orm => (await orm.select().from(invites).where(and(eq(invites.id, id), eq(invites.app_id, appId), visible(tenant))).for('update'))[0]); }
    update(id: string, changes: { state?: string; share_text?: string }) { return withOrm(this.connection, async orm => (await orm.update(invites).set({ ...changes, revision: sql`${invites.revision}+1` }).where(eq(invites.id, id)).returning(columns))[0]); }
    async saveAction(actorId: string, requestId: string, fingerprint: string, response: InvitationResponse) { await withOrm(this.connection, async orm => orm.insert(actions).values({ actor_id: actorId, request_id: requestId, fingerprint, response })); }
}
export class PgInvitationsUnit implements InvitationsUnit {
    readonly repository: InvitationsRepository;
    readonly namespace: string;
    constructor(private readonly db: Database) { this.namespace = db.schema; this.repository = new PgInvitationsRepository(db); }
    transaction<T>(run: (repository: InvitationsRepository) => Promise<T>) { return this.db.transaction(client => run(new PgInvitationsRepository(client))); }
}
