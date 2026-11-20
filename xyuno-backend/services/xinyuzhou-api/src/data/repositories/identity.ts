import { and, eq, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { identityInsertAccounts as accounts } from '../schema/identity-insert.js';
import { withOrm } from '../orm.js';
import { accountTokens } from '../schema/tables.js';
import { pgResult } from '../pg-results.js';
import type { IdentityAccount, KnownIdentityAccount, IdentityRepository, IdentityUnitOfWork } from '../../business/ports/identity.js';
class PgIdentityRepository implements IdentityRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    // Identity also runs against the original core-only schema before product migrations.
    // A fixed SELECT list would require product_status before that column exists; retain
    // the original wildcard read rather than adding DDL, extra probes or dropping fields.
    async findToken(digest: string) {
        return withOrm(this.connection, async orm => pgResult(await orm.execute<KnownIdentityAccount>(sql`SELECT a.*, t.last_seen_at FROM account_tokens t JOIN accounts a ON a.id=t.account_id WHERE t.digest=${digest}`)).rows[0]);
    }
    async touchToken(digest: string) {
        await withOrm(this.connection, async orm => orm.update(accountTokens).set({ last_seen_at: sql`now()` })
            .where(and(eq(accountTokens.digest, digest), sql`${accountTokens.last_seen_at}<now()-interval '5 minutes'`)));
    }
    async insertAccount(id: string, tenantId: string, userId: string) {
        await withOrm(this.connection, async orm => orm.insert(accounts).values({ id, tenant_id: tenantId, upstream_user_id: userId })
            .onConflictDoNothing({ target: [accounts.tenant_id, accounts.upstream_user_id] }));
    }
    async findAccount(tenantId: string, userId: string) {
        return withOrm(this.connection, async orm => pgResult(await orm.execute<IdentityAccount>(sql`SELECT * FROM accounts WHERE tenant_id=${tenantId} AND upstream_user_id=${userId}`)).rows[0]);
    }
    async bindToken(digest: string, accountId: string, tokenId: string) {
        return withOrm(this.connection, async orm => (await orm.insert(accountTokens)
            .values({ digest, account_id: accountId, upstream_token_id: tokenId })
            .onConflictDoUpdate({ target: accountTokens.digest, set: { last_seen_at: sql`now()` } })
            .returning({ account_id: accountTokens.account_id }))[0].account_id);
    }
}
export class PgIdentityUnitOfWork implements IdentityUnitOfWork {
    readonly repository: IdentityRepository;
    constructor(private readonly database: Database) { this.repository = new PgIdentityRepository(database); }
    transaction<T>(run: (repository: IdentityRepository) => Promise<T>) { return this.database.transaction(client => run(new PgIdentityRepository(client))); }
}
