import { migrateComponent } from '../migrations/runner.js';
import { and, eq, getTableColumns, gt, lte, or, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { accounts, browserSessions } from '../schema/tables.js';
import type { BrowserSessionRepository, BrowserSessionUnit } from '../../business/ports/browser-sessions.js';
class PgBrowserSessionRepository implements BrowserSessionRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    async readActive(digest: string) {
        return withOrm(this.connection, async orm => (await orm.select(getTableColumns(browserSessions)).from(browserSessions)
            .innerJoin(accounts, eq(accounts.id, browserSessions.account_id))
            .where(and(eq(browserSessions.digest, digest), gt(browserSessions.idle_until, sql`now()`), gt(browserSessions.expires_at, sql`now()`),
                or(and(eq(browserSessions.support_only, false), eq(accounts.product_status, 'active')), and(eq(browserSessions.support_only, true), eq(accounts.product_status, 'suspended'))))))[0]);
    }
    async localAccount(id: string) {
        return withOrm(this.connection, async orm => (await orm.select().from(accounts).where(eq(accounts.id, id)))[0]);
    }
    async extendIdle(digest: string) { await withOrm(this.connection, async orm => orm.update(browserSessions).set({ idle_until: sql`LEAST(${browserSessions.expires_at},now()+interval '7 days')` }).where(eq(browserSessions.digest, digest))); }
    async existsLive(digest: string) { return withOrm(this.connection, async orm => (await orm.select({ present: sql<number>`1` }).from(browserSessions).where(and(eq(browserSessions.digest, digest), gt(browserSessions.idle_until, sql`now()`), gt(browserSessions.expires_at, sql`now()`)))).length > 0); }
    async accountStatusForShare(accountId: string) { return withOrm(this.connection, async orm => (await orm.select({ product_status: accounts.product_status }).from(accounts).where(eq(accounts.id, accountId)).for('share'))[0]?.product_status); }
    async remove(digest: string) { await withOrm(this.connection, async orm => orm.delete(browserSessions).where(eq(browserSessions.digest, digest))); }
    async insert(digest: string, accountId: string, credential: string | null, supportOnly: boolean) {
        await withOrm(this.connection, async orm => orm.insert(browserSessions).values({ digest, account_id: accountId, credential,
            idle_until: sql`now()+CASE WHEN ${supportOnly} THEN interval '30 minutes' ELSE interval '7 days' END`,
            expires_at: sql`now()+CASE WHEN ${supportOnly} THEN interval '30 minutes' ELSE interval '30 days' END`, support_only: supportOnly }));
    }
    async collect() { await withOrm(this.connection, async orm => orm.delete(browserSessions).where(or(lte(browserSessions.idle_until, sql`now()`), lte(browserSessions.expires_at, sql`now()`)))); }
}
export class PgBrowserSessionUnit implements BrowserSessionUnit {
    readonly repository: BrowserSessionRepository;
    constructor(private readonly db: Database) { this.repository = new PgBrowserSessionRepository(db); }
    transaction<T>(run: (repository: BrowserSessionRepository) => Promise<T>) { return this.db.transaction(client => run(new PgBrowserSessionRepository(client))); }
    async migrate() {
        await this.db.transaction(async client => { await migrateComponent(client, 'sessions', this.db.schema); });
    }
}
