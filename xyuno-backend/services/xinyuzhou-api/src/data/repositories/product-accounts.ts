import { accountContentBytes, accountContentSizes } from './account-content-bytes.js';
import { PgAccountsRepository } from './accounts.js';
// Bind unvalidated legacy inputs and pre-serialized JSON without a column encoder.
// Keep undefined as PostgreSQL NULL; typed values below are validated primitives only.
import { accountManagement } from '../schema/account-management.js';
import { readAccountDetails } from './account-details.js';
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { pgResult } from '../pg-results.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { ProductAccountsRepository, AccountListRow, AccountStatus, AccountFilters, AccountOrder, AccountPosition, OperationRow, ActivityRow, VisitRow } from '../../business/ports/product-accounts.js';
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw('')); }
export class PgProductAccountsRepository implements ProductAccountsRepository {
    constructor(private readonly client: PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.client, run); }
    private run<T extends Record<string, unknown>>(query: SQL) { return drizzle({ client: this.client }).execute<T>(query).then(result => pgResult(result)); }
    async contactDetails(accountId: string) {
        const { phone, email, upstream_user_id } = await readAccountDetails(this.client, accountId);
        return { phone, email, upstream_user_id };
    }
    findAccount(values: [
        id: string,
        tenant: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: alias(tables.accounts,"a").id, tenant_id: alias(tables.accounts,"a").tenant_id, display: alias(tables.accounts,"a").display, revision: alias(tables.accounts,"a").revision, is_beta: sql<boolean>`COALESCE(${accountManagement.is_beta},false)`, product_status: alias(tables.accounts,"a").product_status, suspension_reason: alias(tables.accounts,"a").suspension_reason, xiaohongshu_id: alias(tables.accounts,"a").xiaohongshu_id, registration_source: sql<string>`CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${alias(tables.accounts,"a").registration_source} END`, created_at: alias(tables.accounts,"a").created_at, sort_time: sql<string>`${alias(tables.accounts,"a").created_at}::text`.as("sort_time"), online_ms: sql<number>`COALESCE(${alias(tables.accountActivity,"u").total_ms},0)::float8`.as("online_ms"), last_active_at: alias(tables.accountActivity,"u").last_active_at }).from(alias(tables.accounts,"a")).leftJoin(accountManagement,sql`${accountManagement.account_id}=${alias(tables.accounts,"a").id}`).leftJoin(alias(tables.accountActivity,"u"), sql`${alias(tables.accountActivity,"u").account_id}=${alias(tables.accounts,"a").id}`).where(sql`${alias(tables.accounts,"a").id}=${sql.param(values[0])} AND ${alias(tables.accounts,"a").product_status}<>'deleted' AND (${sql.param(values[1])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[1])})`))); }
    activityDays(values: [
        id: string,
        before: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ day: sql<string>`${tables.accountActivityDays.day}::text`.as("day"), active_ms: sql<number>`${tables.accountActivityDays.active_ms}::float8`.as("active_ms") }).from(tables.accountActivityDays).where(sql`${tables.accountActivityDays.account_id}=${sql.param(values[0])} AND (${sql.param(values[1])}='' OR ${tables.accountActivityDays.day}<NULLIF(${sql.param(values[1])},'')::date)`).orderBy(desc(tables.accountActivityDays.day)).limit(91))); }
    recentOperations(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ actor_id: tables.productOperations.actor_id, action: tables.productOperations.action, details: tables.productOperations.details, created_at: tables.productOperations.created_at }).from(tables.productOperations).where(sql`${tables.productOperations.resource_id}=${sql.param(values[0])}`).orderBy(desc(tables.productOperations.created_at), desc(tables.productOperations.id)).limit(30))); }
    exportAccounts(values: AccountFilters) { return this.query(async orm => rowsResult(await orm.select({ id: alias(tables.accounts,"a").id, tenant_id: alias(tables.accounts,"a").tenant_id, display: sql<AccountListRow["display"]>`jsonb_build_object('name',${alias(tables.accounts,"a").display}->>'name')`, is_beta: sql<boolean>`COALESCE(${accountManagement.is_beta},false)`, product_status: alias(tables.accounts,"a").product_status, suspension_reason: alias(tables.accounts,"a").suspension_reason, xiaohongshu_id: alias(tables.accounts,"a").xiaohongshu_id, registration_source: sql<string>`CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${alias(tables.accounts,"a").registration_source} END`, created_at: alias(tables.accounts,"a").created_at, sort_time: sql<string>`${alias(tables.accounts,"a").created_at}::text`.as("sort_time"), online_ms: sql<number>`COALESCE(${alias(tables.accountActivity,"u").total_ms},0)::float8`.as("online_ms"), last_active_at: alias(tables.accountActivity,"u").last_active_at }).from(alias(tables.accounts,"a")).leftJoin(accountManagement,sql`${accountManagement.account_id}=${alias(tables.accounts,"a").id}`).leftJoin(alias(tables.accountActivity,"u"), sql`${alias(tables.accountActivity,"u").account_id}=${alias(tables.accounts,"a").id}`).where(sql`(${sql.param(values[0])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[0])}) AND ${alias(tables.accounts,"a").product_status}<>'deleted' AND (${sql.param(values[1])}='' OR ${alias(tables.accounts,"a").product_status}=ANY(string_to_array(${sql.param(values[1])},',')))
    AND (${sql.param(values[5] ?? '')}='' OR COALESCE(NULLIF(CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${alias(tables.accounts,"a").registration_source} END,''),'unknown')=ANY(string_to_array(${sql.param(values[5] ?? '')},',')))
    AND (${sql.param(values[4])}::boolean IS NULL OR COALESCE(${accountManagement.is_beta},false)=${sql.param(values[4])})
    AND (NOT ${sql.param(values[2])}::boolean OR ${alias(tables.accounts,"a").xiaohongshu_id} IS NULL)
    AND (${sql.param(values[3])}='' OR strpos(lower(concat_ws(' ',${alias(tables.accounts,"a").xiaohongshu_id},${alias(tables.accounts,"a").display}->>'name',${alias(tables.accounts,"a").id})),lower(${sql.param(values[3])}))>0)`).orderBy(sql`${alias(tables.accounts,"a").created_at} DESC`, sql`${alias(tables.accounts,"a").id} DESC`).limit(100001))); }
    listAccounts(values: AccountFilters, order: AccountOrder, after: AccountPosition | null, limit: number, offset = 0) {
        const a = alias(tables.accounts, "a"), u = alias(tables.accountActivity, "u");
        const filters = sql`(${sql.param(values[0])}::text IS NULL OR ${a.tenant_id}=${sql.param(values[0])}) AND ${a.product_status}<>'deleted' AND (${sql.param(values[1])}='' OR ${a.product_status}=ANY(string_to_array(${sql.param(values[1])},',')))
    AND (${sql.param(values[5] ?? '')}='' OR COALESCE(NULLIF(CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${a.registration_source} END,''),'unknown')=ANY(string_to_array(${sql.param(values[5] ?? '')},',')))
    AND (${sql.param(values[4])}::boolean IS NULL OR COALESCE(${accountManagement.is_beta},false)=${sql.param(values[4])})
    AND (NOT ${sql.param(values[2])}::boolean OR ${a.xiaohongshu_id} IS NULL)
    AND (${sql.param(values[3])}='' OR strpos(lower(concat_ws(' ',${a.xiaohongshu_id},${a.display}->>'name',${a.id})),lower(${sql.param(values[3])}))>0)`;
        const sizeSort = order.field === 'used_data_bytes';
        const key = {
            used_data_bytes: sql`account_sizes.bytes`,
            created_at: sql`${a.created_at}`,
            name: sql`COALESCE(NULLIF(${a.display}->>'name',''), ${a.id})`,
            online_ms: sql`COALESCE(${u.total_ms},0)`,
            last_active_at: sql`${u.last_active_at}`,
            is_beta: sql`COALESCE(${accountManagement.is_beta},false)`,
            product_status: sql`${a.product_status}`,
            registration_source: sql`CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${a.registration_source} END`,
        }[order.field];
        const direction = order.direction === 'asc' ? sql`ASC` : sql`DESC`;
        const compare = order.direction === 'asc' ? sql`>` : sql`<`;
        let seek = sql`true`;
        if (after) {
            // Unknown values stay last in either direction. IDs break ties and continue through NULL rows.
            seek = after.value === null ? sql`${key} IS NULL AND ${a.id} ${compare} ${after.id}`
                : sql`${key} IS NULL OR (${key}, ${a.id}) ${compare} (${after.value}, ${after.id})`;
        }
        return this.query(async orm => {
            const usedBytes = sizeSort ? sql<string | null>`account_sizes.bytes::text` : accountContentBytes(a.id);
            const query = orm.select({
                order_value: sql<string | null>`(${key})::text`, used_data_bytes: usedBytes,
                id: a.id, tenant_id: a.tenant_id, display: sql<AccountListRow["display"]>`jsonb_build_object('name',${a.display}->>'name')`, revision: a.revision,
                is_beta: sql<boolean>`COALESCE(${accountManagement.is_beta},false)`, product_status: a.product_status,
                suspension_reason: a.suspension_reason, xiaohongshu_id: a.xiaohongshu_id,
                registration_source: sql<string>`CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${a.registration_source} END`,
                created_at: a.created_at, sort_time: sql<string>`${a.created_at}::text`,
                online_ms: sql<number>`COALESCE(${u.total_ms},0)::float8`, last_active_at: u.last_active_at,
            }).from(a).leftJoin(accountManagement,sql`${accountManagement.account_id}=${a.id}`)
                .leftJoin(u,sql`${u.account_id}=${a.id}`);
            if (sizeSort) {
                const candidates = orm.select({ id: a.id }).from(a)
                    .leftJoin(accountManagement,sql`${accountManagement.account_id}=${a.id}`).where(filters);
                query.leftJoin(accountContentSizes(candidates.getSQL()),sql`account_sizes.id=${a.id}`);
            }
            return rowsResult(await query.where(sql`(${filters}) AND (${seek})`)
                .orderBy(sql`${key} ${direction} NULLS LAST`, sql`${a.id} ${direction}`).limit(limit).offset(offset));
        });
    }
    countAccounts(values: AccountFilters) { return this.query(async orm => rowsResult(await orm.select({ total: sql<number>`count(*)::int`.as("total") }).from(alias(tables.accounts,"a")).leftJoin(accountManagement,sql`${accountManagement.account_id}=${alias(tables.accounts,"a").id}`).where(sql`(${sql.param(values[0])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[0])}) AND ${alias(tables.accounts,"a").product_status}<>'deleted' AND (${sql.param(values[1])}='' OR ${alias(tables.accounts,"a").product_status}=ANY(string_to_array(${sql.param(values[1])},',')))
    AND (${sql.param(values[5] ?? '')}='' OR COALESCE(NULLIF(CASE WHEN ${accountManagement.created_by_admin} THEN 'admin' ELSE ${alias(tables.accounts,"a").registration_source} END,''),'unknown')=ANY(string_to_array(${sql.param(values[5] ?? '')},',')))
    AND (${sql.param(values[4])}::boolean IS NULL OR COALESCE(${accountManagement.is_beta},false)=${sql.param(values[4])})
    AND (NOT ${sql.param(values[2])}::boolean OR ${alias(tables.accounts,"a").xiaohongshu_id} IS NULL)
    AND (${sql.param(values[3])}='' OR strpos(lower(concat_ws(' ',${alias(tables.accounts,"a").xiaohongshu_id},${alias(tables.accounts,"a").display}->>'name',${alias(tables.accounts,"a").id})),lower(${sql.param(values[3])}))>0)`))); }
    countOnline(values: [
        tenant: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ online: sql<number>`count(*)::int`.as("online") }).from(alias(tables.accounts,"a")).innerJoin(alias(tables.accountActivity,"u"), sql`${alias(tables.accountActivity,"u").account_id}=${alias(tables.accounts,"a").id}`).where(sql`(${sql.param(values[0])}::text IS NULL OR ${alias(tables.accounts,"a").tenant_id}=${sql.param(values[0])}) AND ${alias(tables.accounts,"a").product_status}='active' AND ${alias(tables.accountActivity,"u").last_active_at}>now()-interval '5 minutes'`)));
    }
    recordOperation(values: [
        id: string,
        actorId: string,
        tenant: string,
        action: string,
        resourceId: string,
        details: string | undefined
    ]) { return this.query(async orm => orm.insert(tables.productOperations).values({ id: values[0], actor_id: values[1], tenant_id: values[2], action: values[3], resource_id: values[4], details: sql`${sql.param(values[5])}` }).execute()); }
    async updateProfile(id: string, display: Record<string, string>, xiaohongshuId?: string | null) {
        const [row] = await this.query(orm => orm.update(tables.accounts).set({
            display: sql`${tables.accounts.display} || ${JSON.stringify(display)}::jsonb`,
            xiaohongshu_id: xiaohongshuId,
            revision: sql`${tables.accounts.revision}+1`,
        }).where(sql`${tables.accounts.id}=${id}`).returning({revision: tables.accounts.revision}));
        return row.revision;
    }
    setContactPhone(id: string, phone: string | null) {
        return new PgAccountsRepository(this.client).setContactPhone(id, phone);
    }
    async lockEmailAddress(key: string) {
        await this.run(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`);
    }
    async emailInUse(email: string) {
        const { rows: [result] } = await this.run<{ used: boolean }>(sql`SELECT EXISTS(
            SELECT 1 FROM ${tables.emailAccounts} WHERE ${tables.emailAccounts.email}=${email}
            UNION ALL SELECT 1 FROM ${tables.authIdentities} WHERE ${tables.authIdentities.provider}='email' AND ${tables.authIdentities.subject}=${email}
        ) AS used`);
        return result.used;
    }
    async renameEmail(id: string, oldEmail: string, email: string) {
        await this.query(async orm => {
            await orm.update(tables.emailAccounts).set({ email }).where(sql`${tables.emailAccounts.account_id}=${id}`);
            await orm.delete(tables.authIdentities).where(sql`${tables.authIdentities.account_id}=${id}
                AND ${tables.authIdentities.provider}='email' AND ${tables.authIdentities.subject}=${oldEmail}`);
            await orm.insert(tables.authIdentities).values({ provider: 'email', subject: email, account_id: id });
        });
    }
    async setBeta(id: string, beta: boolean) {
        await this.query(orm => orm.insert(accountManagement).values({ account_id: id, is_beta: beta }).onConflictDoUpdate({ target: accountManagement.account_id, set: { is_beta: beta } }).execute());
    }
    setStatus(values: [
        id: string,
        status: string,
        reason: string
    ]) { return this.query(async orm => orm.update(tables.accounts).set({ product_status: values[1], suspension_reason: values[2] }).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).execute()); }
    async markDeleted(id: string) {
        await this.query(orm => orm.update(tables.accounts).set({ product_status: 'deleted' }).where(sql`${tables.accounts.id}=${id}`));
    }
    revokeSessions(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.browserSessions).where(sql`${tables.browserSessions.account_id}=${sql.param(values[0])}`).execute()); }
    removeVisits(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.accountActivityVisits).where(sql`${tables.accountActivityVisits.account_id}=${sql.param(values[0])}`).execute()); }
    startAccountSavepoint(values: [
    ]) { return this.run<Record<string, unknown>>(statement('SAVEPOINT beta_account', values)); }
    lockAccount(values: [
        id: string,
        tenant: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id, tenant_id: tables.accounts.tenant_id, product_status: tables.accounts.product_status }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])} AND ${tables.accounts.product_status}<>'deleted' AND (${sql.param(values[1])}::text IS NULL OR ${tables.accounts.tenant_id}=${sql.param(values[1])})`).for("update"))); }
    releaseAccountSavepoint(values: [
    ]) { return this.run<Record<string, unknown>>(statement('RELEASE SAVEPOINT beta_account', values)); }
    rollbackAccountSavepoint(values: [
    ]) { return this.run<Record<string, unknown>>(statement('ROLLBACK TO SAVEPOINT beta_account', values)); }
    async lockAccountForBackfill([id, tenant]: [string, unknown]) {
        const { rows } = await this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id,
            tenant_id: tables.accounts.tenant_id, revision: tables.accounts.revision, product_status: tables.accounts.product_status, xiaohongshu_id: tables.accounts.xiaohongshu_id })
            .from(tables.accounts).where(sql`${tables.accounts.id}=${id} AND ${tables.accounts.product_status}<>'deleted' AND (${tenant}::text IS NULL OR ${tables.accounts.tenant_id}=${tenant})`).for('update')));
        if (!rows.length) return { rows: [] };
        const [marker] = await this.query(orm => orm.select({ beta: accountManagement.is_beta }).from(accountManagement).where(sql`${accountManagement.account_id}=${id}`));
        return { rows: [{ ...rows[0], is_beta: marker?.beta ?? false }] };
    }
    shareAccountStatus(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ product_status: tables.accounts.product_status }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).for("share"))); }
    ensureActivity(values: [
        id: string
    ]) { return this.query(async orm => orm.insert(tables.accountActivity).values({ account_id: values[0] }).onConflictDoNothing().execute()); }
    lockActivity(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.accountActivity).where(sql`${tables.accountActivity.account_id}=${sql.param(values[0])}`).for("update"))); }
    removeExpiredVisits(values: [
        id: string,
        before: Date
    ]) { return this.query(async orm => orm.delete(tables.accountActivityVisits).where(sql`${tables.accountActivityVisits.account_id}=${sql.param(values[0])} AND ${tables.accountActivityVisits.last_seen_at}<${sql.param(values[1])}`).execute()); }
    findVisit(values: [
        id: string,
        visit: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.accountActivityVisits).where(sql`${tables.accountActivityVisits.account_id}=${sql.param(values[0])} AND ${tables.accountActivityVisits.visit_id}=${sql.param(values[1])}`))); }
    countVisits(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ n: sql<number>`count(*)::int`.as("n") }).from(tables.accountActivityVisits).where(sql`${tables.accountActivityVisits.account_id}=${sql.param(values[0])}`))); }
    dayActivity(values: [
        id: string,
        day: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ active_ms: tables.accountActivityDays.active_ms }).from(tables.accountActivityDays).where(sql`${tables.accountActivityDays.account_id}=${sql.param(values[0])} AND ${tables.accountActivityDays.day}=${sql.param(values[1])}`))); }
    addDayActivity(values: [
        id: string,
        day: string,
        amount: number
    ]) {
        return this.query(async orm => orm.insert(tables.accountActivityDays).values({ account_id: values[0], day: sql`${sql.param(values[1])}`, active_ms: sql`${sql.param(values[2])}` }).onConflictDoUpdate({ target: [tables.accountActivityDays.account_id,tables.accountActivityDays.day], set: { active_ms: sql`account_activity_days.active_ms+EXCLUDED.active_ms` } }).execute());
    }
    updateActivity(values: [
        id: string,
        added: number,
        credited: boolean,
        now: Date,
        active: boolean
    ]) {
        return this.query(async orm => orm.update(tables.accountActivity).set({ total_ms: sql`${tables.accountActivity.total_ms}+${sql.param(values[1])}`, accounted_until: sql`CASE WHEN ${sql.param(values[2])}::boolean THEN ${sql.param(values[3])} ELSE ${tables.accountActivity.accounted_until} END`, last_active_at: sql`CASE WHEN ${sql.param(values[4])}::boolean THEN ${sql.param(values[3])} ELSE ${tables.accountActivity.last_active_at} END` }).where(sql`${tables.accountActivity.account_id}=${sql.param(values[0])}`).execute());
    }
    upsertVisit(values: [
        id: string,
        visit: string,
        sequence: number,
        now: Date
    ]) {
        return this.query(async orm => orm.insert(tables.accountActivityVisits).values({ account_id: values[0], visit_id: values[1], sequence: sql`${sql.param(values[2])}`, last_seen_at: sql`${sql.param(values[3])}` }).onConflictDoUpdate({ target: [tables.accountActivityVisits.account_id,tables.accountActivityVisits.visit_id], set: { sequence: sql`${sql.param(values[2])}`, last_seen_at: sql`${sql.param(values[3])}` } }).execute());
    }
    async lockXiaohongshu(value: string) { await this.run(sql `SELECT pg_advisory_xact_lock(hashtextextended(${'xiaohongshu:' + value},0))`); }
    async findXiaohongshu(value: string) { return (await this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id, product_status: tables.accounts.product_status }).from(tables.accounts).where(sql`${tables.accounts.xiaohongshu_id}=${sql.param([value][0])}`)))).rows[0]; }
}
