import type { ManagedSkAccount, ManagedSkIntent, ManagedSkDelivery } from '../../business/ports/managed-account-sk.js';
import { randomUUID } from 'node:crypto';
import { lockEnabledInvitePolicy } from './invitations.js';
import { contactPhones } from '../schema/contact-phones.js';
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
import type { AdminCustomerCreation, EmailUnit, EmailRepository, EmailAccount, AccountStatus, LimitRow, Challenge, Invitation, AllocatedAccount, Empty, RotationBinding, RotationIntent, LoginDevice } from '../../business/ports/email.js';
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
    handle() { return this.connection; }
    async skAccount(accountId: string, lock = false) {
        return (await this.run<ManagedSkAccount & Empty>(sql`SELECT a.id,a.tenant_id,a.upstream_user_id,a.product_status,
            e.account_id IS NOT NULL AS has_email,e.allocation_subject FROM accounts a LEFT JOIN email_accounts e ON e.account_id=a.id
            WHERE a.id=${accountId} ${lock ? sql`FOR UPDATE OF a` : sql``}`)).rows[0];
    }
    async skIntent(accountId: string, operationId?: string) {
        return (await this.run<ManagedSkIntent & Empty>(sql`SELECT * FROM admin_account_sk_operations WHERE account_id=${accountId}
            AND ${operationId ? sql`operation_id=${operationId}::uuid` : sql`state='pending'`}`)).rows[0];
    }
    async skApp(accountId: string) {
        return (await this.run<{app_id:string}>(sql`SELECT app_id FROM admin_account_sk_operations WHERE account_id=${accountId}
            AND state='completed' ORDER BY completed_at DESC LIMIT 1`)).rows[0]?.app_id;
    }
    async saveSkIntent(i: ManagedSkIntent) {
        await this.run(sql`INSERT INTO admin_account_sk_operations(account_id,operation_id,actor_id,action,tenant_id,app_id,device_id,key_id,subject)
            VALUES(${i.account_id},${i.operation_id}::uuid,${i.actor_id},${i.action},${i.tenant_id},${i.app_id},${i.device_id},${i.key_id},${i.subject})`);
    }
    async finishManagedSk(i: ManagedSkIntent, r: ManagedSkDelivery, sealed: string) {
        if (i.action === 'issue')
            await this.query(orm => orm.update(tables.accounts).set({upstream_user_id:r.device_id}).where(sql`${tables.accounts.id}=${i.account_id}`));
        await this.query(orm => orm.update(tables.emailAccounts).set({credential:sealed,allocation_subject:i.subject}).where(sql`${tables.emailAccounts.account_id}=${i.account_id}`));
        await this.query(orm => orm.delete(tables.browserSessions).where(sql`${tables.browserSessions.account_id}=${i.account_id}`));
        await this.run(sql`UPDATE admin_account_sk_operations SET state='completed',completed_at=now() WHERE account_id=${i.account_id} AND operation_id=${i.operation_id}::uuid`);
        await this.query(orm => orm.insert(tables.productOperations).values({id:'op_'+randomUUID(),actor_id:i.actor_id,tenant_id:i.tenant_id,
            action:'account_sk_'+i.action,resource_id:i.account_id,details:{operation_id:i.operation_id,app_id:r.app_id,device_id:r.device_id,key_id:r.key_id}}));
    }
    async rejectSkIntent(i: ManagedSkIntent) {
        await this.run(sql`UPDATE admin_account_sk_operations SET state='rejected',completed_at=now() WHERE account_id=${i.account_id} AND operation_id=${i.operation_id}::uuid`);
    }
    async loginDevice(accountId: string, keyDigest: string) {
        return (await this.run<LoginDevice & Empty>(sql`SELECT t.upstream_token_id AS key_id,a.tenant_id,a.upstream_user_id AS device_id
            FROM account_tokens t JOIN accounts a ON a.id=t.account_id WHERE t.account_id=${accountId} AND t.digest=${keyDigest} AND a.upstream_user_id IS NOT NULL`)).rows[0];
    }
    async rotationBinding(accountId: string) {
        return (await this.run<RotationBinding & Empty>(sql`SELECT e.account_id,e.credential,e.allocation_subject,a.tenant_id,a.upstream_user_id,a.product_status
            FROM accounts a JOIN email_accounts e ON e.account_id=a.id WHERE a.id=${accountId} FOR UPDATE OF a`)).rows[0];
    }
    async rotation(accountId: string, operationId?: string) {
        return (await this.run<RotationIntent & Empty>(sql`SELECT operation_id,old_key_id,completed_at FROM email_sk_rotations
            WHERE account_id=${accountId} AND ${operationId ? sql`operation_id=${operationId}::uuid` : sql`completed_at IS NULL`}`)).rows[0];
    }
    async rotationSession(accountId: string, sessionDigest: string) {
        return (await this.run(sql`SELECT 1 FROM browser_sessions WHERE account_id=${accountId} AND digest=${sessionDigest} AND credential IS NOT NULL
            AND NOT support_only AND expires_at>now() AND idle_until>now() FOR SHARE`)).rows.length > 0;
    }
    async rotationToken(accountId: string, skDigest: string) {
        return (await this.query(orm => orm.select({ id: tables.accountTokens.upstream_token_id }).from(tables.accountTokens)
            .where(sql`${tables.accountTokens.account_id}=${accountId} AND ${tables.accountTokens.digest}=${skDigest}`)))[0]?.id;
    }
    async startRotation(accountId: string, operationId: string, oldKey: string) {
        await this.run(sql`INSERT INTO email_sk_rotations(account_id,operation_id,old_key_id) VALUES(${accountId},${operationId}::uuid,${oldKey})`);
    }
    async finishRotation(accountId: string, operationId: string, credential: string) {
        await this.query(orm => orm.update(tables.emailAccounts).set({credential}).where(sql`${tables.emailAccounts.account_id}=${accountId}`));
        await this.query(orm => orm.delete(tables.browserSessions).where(sql`${tables.browserSessions.account_id}=${accountId}`));
        await this.run(sql`UPDATE email_sk_rotations SET completed_at=now() WHERE account_id=${accountId} AND operation_id=${operationId}::uuid`);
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
    async recordAttempt(i: { emailKey: string; purpose: 'register' | 'reset'; generation: string; issued: Date; state: 'accepted' | 'failed'; requestId?: string; error?: string }) {
        await this.run<Empty>(statement('INSERT INTO email_delivery_attempts(email_key,purpose,generation,issued_at,state,provider_request_id,provider_error) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [i.emailKey, i.purpose, i.generation, i.issued, i.state, i.requestId ?? null, i.error ? i.error.slice(0, 200) : null]));
    }
    async updatePassword(email: string, passwordHash: string) { await this.run<Empty>(statement('UPDATE email_accounts SET password_hash=$2 WHERE email=$1', [email, passwordHash])); }
    async revokeSessions(accountId: string) { await this.run<Empty>(statement('DELETE FROM browser_sessions WHERE account_id=$1', [accountId])); }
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
