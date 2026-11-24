import { contactPhones } from '../schema/contact-phones.js';
import { randomUUID } from 'node:crypto';
import { lockEnabledInvitePolicy } from './invitations.js';
import { accountManagement } from '../schema/account-management.js';
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrateComponent } from '../migrations/runner.js';
import { pgResult } from '../pg-results.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import type { AdminCustomerCreation, EmailUnit, EmailRepository, EmailAccount, AccountStatus, LimitRow, Challenge, Invitation, AllocatedAccount, Empty } from '../../business/ports/email.js';
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(piece => /^\$\d+$/.test(piece) ? sql `${sql.param(values[Number(piece.slice(1)) - 1])}` : sql.raw(piece)), sql.raw('')); }
export class PgEmailRepository implements EmailRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) {
        if (this.connection instanceof Database) {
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
        }
        return pgResult(await drizzle({ client: this.connection }).execute<T>(query));
    }
    async accountCreationReplay(actorId: string, key: string) {
        return (await this.query(orm => orm.select({ fingerprint: tables.productAdminRequests.fingerprint, result: tables.productAdminRequests.result })
            .from(tables.productAdminRequests).where(sql`${tables.productAdminRequests.actor_id}=${actorId} AND ${tables.productAdminRequests.request_id}=${key}`)))[0];
    }
    async finishAdminCreation(input: AdminCustomerCreation) {
        const { accountId, tenant, actorId, requestId, fingerprint, display, phone, xiaohongshu, beta } = input;
        const result = { id: accountId };
        await this.query(async orm => {
            await orm.update(tables.accounts).set({ display, xiaohongshu_id: xiaohongshu }).where(sql`${tables.accounts.id}=${accountId}`);
            if (phone) await orm.insert(contactPhones).values({ account_id: accountId, phone });
            await orm.insert(accountManagement).values({ account_id: accountId, is_beta: beta, created_by_admin: true });
            await orm.insert(tables.productOperations).values({ id: 'op_' + randomUUID(), actor_id: actorId, tenant_id: tenant, action: 'account_create', resource_id: accountId, details: { is_beta: beta } });
            await orm.insert(tables.productAdminRequests).values({ actor_id: actorId, request_id: requestId, fingerprint, result });
        });
        return result;
    }
    collectLimits(values: [
    ]) { return this.query(async orm => orm.delete(tables.emailAuthLimits).where(sql`${tables.emailAuthLimits.until_at} < now() - interval '2 days'`).execute()); }
    collectChallenges(values: [
    ]) { return this.query(async orm => orm.delete(tables.emailChallenges).where(sql`${tables.emailChallenges.expires_at} < now() - interval '2 days'`).execute()); }
    lockEmail(values: [
        key: string
    ]) { return this.run<Empty>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    accountStatus(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ product_status: tables.accounts.product_status, suspension_reason: tables.accounts.suspension_reason }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).for("share"))); }
    consumeLimit(values: [
        bucket: string,
        until: Date,
        now: Date
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.emailAuthLimits).values({ bucket: values[0], hits: sql`1`, until_at: values[1] }).onConflictDoUpdate({ target: [tables.emailAuthLimits.bucket], set: { hits: sql`CASE WHEN email_auth_limits.until_at <= ${sql.param(values[2])} THEN 1 ELSE email_auth_limits.hits+1 END`, until_at: sql`CASE WHEN email_auth_limits.until_at <= ${sql.param(values[2])} THEN EXCLUDED.until_at ELSE email_auth_limits.until_at END` } }).returning()));
    }
    challengeResend(values: [
        emailKey: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ resend_at: tables.emailChallenges.resend_at }).from(tables.emailChallenges).where(sql`${tables.emailChallenges.email_key}=${sql.param(values[0])}`)));
    }
    reserveChallenge(values: [
        emailKey: string,
        generation: string,
        digest: string,
        issued: Date,
        expires: Date,
        resend: Date
    ]) {
        return this.query(async orm => orm.insert(tables.emailChallenges).values({ email_key: values[0], generation: values[1], digest: values[2], state: sql`'pending'`, issued_at: values[3], expires_at: values[4], resend_at: values[5] }).onConflictDoUpdate({ target: [tables.emailChallenges.email_key], set: { generation: sql`EXCLUDED.generation`, digest: sql`EXCLUDED.digest`, state: sql`'pending'`, attempts: sql`0`, issued_at: sql`EXCLUDED.issued_at`, expires_at: sql`EXCLUDED.expires_at`, resend_at: sql`EXCLUDED.resend_at` } }).execute());
    }
    markSent(values: [
        emailKey: string,
        generation: string,
        state: string
    ]) { return this.query(async orm => orm.update(tables.emailChallenges).set({ state: values[2] }).where(sql`${tables.emailChallenges.email_key}=${sql.param(values[0])} AND ${tables.emailChallenges.generation}=${sql.param(values[1])} AND ${tables.emailChallenges.state}='pending'`).execute()); }
    markFailed(values: [
        emailKey: string,
        generation: string
    ]) { return this.query(async orm => orm.update(tables.emailChallenges).set({ state: sql`'failed'` }).where(sql`${tables.emailChallenges.email_key}=${sql.param(values[0])} AND ${tables.emailChallenges.generation}=${sql.param(values[1])} AND ${tables.emailChallenges.state}='pending'`).execute()); }
    async allocationExists(subject: string) {
        return this.query(async orm => (await orm.select({ id: tables.emailAccounts.account_id }).from(tables.emailAccounts)
            .where(sql`${tables.emailAccounts.allocation_subject}=${subject}`)).length > 0);
    }
    findEmail(values: [
        email: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.emailAccounts).where(sql`${tables.emailAccounts.email}=${sql.param(values[0])}`))); }
    registrationIdentity(values: [
        id: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ xiaohongshu_id: tables.accounts.xiaohongshu_id }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`)));
    }
    lockChallenge(values: [
        emailKey: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.emailChallenges).where(sql`${tables.emailChallenges.email_key}=${sql.param(values[0])}`).for("update"))); }
    recordBadCode(values: [
        emailKey: string
    ]) { return this.query(async orm => orm.update(tables.emailChallenges).set({ attempts: sql`${tables.emailChallenges.attempts}+1` }).where(sql`${tables.emailChallenges.email_key}=${sql.param(values[0])}`).execute()); }
    policyEnabled(tenant: string) { return lockEnabledInvitePolicy(this.connection, tenant); }
    lockInvitation(values: [
        code: string,
        appId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.registrationInvites).where(sql`${tables.registrationInvites.code}=${sql.param(values[0])} AND ${tables.registrationInvites.app_id}=${sql.param(values[1])}`).for("update"))); }
    async insertLocalAccount(id: string, tenant: string) {
        await this.query(orm => orm.insert(tables.accounts).values({ id, tenant_id: tenant }));
    }
    allocateAccount(values: [
        id: string,
        tenant: string,
        user: string
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.accounts).values({ id: values[0], tenant_id: values[1], upstream_user_id: values[2] }).onConflictDoUpdate({ target: [tables.accounts.tenant_id,tables.accounts.upstream_user_id], set: { upstream_user_id: sql`EXCLUDED.upstream_user_id` } }).returning()));
    }
    saveRegistrationIdentity(values: [
        id: string,
        xiaohongshu: string | null,
        source: string
    ]) { return this.query(async orm => {
        await orm.update(tables.accounts).set({ xiaohongshu_id: values[1], registration_source: values[2] }).where(sql`${tables.accounts.id}=${values[0]}`);
        return orm.insert(accountManagement).values({ account_id: values[0], is_beta: true }).onConflictDoUpdate({ target: accountManagement.account_id, set: { is_beta: true } }).execute();
    }); }
    insertIdentity(values: [
        provider: string,
        subject: string,
        id: string
    ]) { return this.query(async orm => orm.insert(tables.authIdentities).values({ provider: values[0], subject: values[1], account_id: values[2] }).execute()); }
    bindToken(values: [
        digest: string,
        id: string,
        tokenId: string
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.accountTokens).values({ digest: values[0], account_id: values[1], upstream_token_id: values[2] }).onConflictDoUpdate({ target: [tables.accountTokens.digest], set: { last_seen_at: sql`now()` }, setWhere: sql`account_tokens.account_id=EXCLUDED.account_id` }).returning({ account_id: tables.accountTokens.account_id })));
    }
    saveEmail(values: [
        email: string,
        id: string,
        passwordHash: string,
        credential: string | null,
        allocation: string | null,
        consent: string,
        invitation: string
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.emailAccounts).values({ email: values[0], account_id: values[1], password_hash: values[2], credential: values[3], allocation_subject: values[4], consent_version: values[5], invitation: values[6] }).returning()));
    }
    consumeChallenge(values: [
        emailKey: string
    ]) { return this.query(async orm => orm.update(tables.emailChallenges).set({ state: sql`'used'`, digest: sql`''` }).where(sql`${tables.emailChallenges.email_key}=${sql.param(values[0])}`).execute()); }
    consumeInvitation(values: [
        id: string,
        accountId: string,
        now: Date
    ]) { return this.query(async orm => orm.update(tables.registrationInvites).set({ used_by: values[1], used_at: values[2], revision: sql`${tables.registrationInvites.revision}+1` }).where(sql`${tables.registrationInvites.id}=${sql.param(values[0])}`).execute()); }
    refundIpAttempt(values: [
        bucket: string
    ]) { return this.query(async orm => orm.update(tables.emailAuthLimits).set({ hits: sql`GREATEST(${tables.emailAuthLimits.hits}-1,0)` }).where(sql`${tables.emailAuthLimits.bucket}=${sql.param(values[0])}`).execute()); }
    clearEmailAttempts(values: [
        bucket: string
    ]) { return this.query(async orm => orm.delete(tables.emailAuthLimits).where(sql`${tables.emailAuthLimits.bucket}=${sql.param(values[0])}`).execute()); }
    async lockRegistrationIdentity(value: string) { await this.run(sql `SELECT pg_advisory_xact_lock(hashtextextended(${'xiaohongshu:' + value},0))`); }
    async findRegistrationOwner(value: string) { return this.query(async orm => (await orm.select({ product_status: tables.accounts.product_status }).from(tables.accounts).where(sql`${tables.accounts.xiaohongshu_id}=${value}`))[0]); }
}
export class PgEmailUnit implements EmailUnit {
    readonly repository: EmailRepository;
    readonly namespace: string;
    constructor(readonly database: Database) { this.repository = new PgEmailRepository(database); this.namespace = database.schema; }
    transaction<T>(run: (repository: EmailRepository) => Promise<T>) { return this.database.transaction(client => run(new PgEmailRepository(client))); }
    migrate() { return this.database.transaction(async (client) => { await drizzle(client).execute(sql `SELECT pg_advisory_xact_lock(hashtextextended(${this.namespace + ':email-schema'},0))`); await migrateComponent(client, 'email', this.namespace); }); }
}
