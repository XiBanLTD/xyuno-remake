import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { withOrm } from '../orm.js';
import { dashboardPresence, generationJobs, emailAccounts } from '../schema/tables.js';
import { PgConversationsRepository } from './conversations.js';
import type { ApplicationRepository, ModelPrice } from '../../business/ports/application.js';
export class PgApplicationRepository implements ApplicationRepository {
    constructor(private readonly db: Database, private readonly billingSchema: string) { if (!/^[a-z][a-z0-9_]{0,62}$/.test(billingSchema))
        throw new Error('Invalid billing schema'); }
    localConsentVersion(accountId: string, acceptVersion?: string) {
        return withOrm(this.db, async orm => {
            const owner = eq(emailAccounts.account_id, accountId);
            const version = { version: emailAccounts.consent_version };
            const [receipt] = acceptVersion
                ? await orm.update(emailAccounts).set({ consent_version: acceptVersion }).where(owner).returning(version)
                : await orm.select(version).from(emailAccounts).where(owner);
            return receipt?.version;
        });
    }
    async guestPresence(id: string, active: boolean, voice: boolean) {
        await withOrm(this.db, orm => orm.insert(dashboardPresence).values({presence_id:id,kind:'guest',active_session:active,voice_playing:voice,last_seen_at:sql`now()`})
            .onConflictDoUpdate({target:dashboardPresence.presence_id,set:{active_session:active,voice_playing:voice,last_seen_at:sql`now()`}}));
    }
    async voicePresence(accountId: string, playing: boolean) {
        await withOrm(this.db, orm => orm.update(dashboardPresence).set({voice_playing:playing,last_seen_at:sql`now()`}).where(eq(dashboardPresence.presence_id,'account:'+accountId)));
    }
    async prices(models: string[]): Promise<ModelPrice[]> { const client = await this.db.connect(); try {
        return pgResult(await drizzle({ client }).execute<ModelPrice>(sql `SELECT model,mode,enabled,unit_price,input_price,output_price,max_charge,revision FROM ${sql.identifier(this.billingSchema)}.prices WHERE model=ANY(${sql.param(models)}::text[])`)).rows;
    }
    catch (error) {
        throw databaseError(error, 'query');
    }
    finally {
        client.release();
    } }
    async requestJob(accountId: string, requestId: string) {
        return withOrm(this.db, async orm => (await orm.select({id:generationJobs.id}).from(generationJobs)
            .where(and(eq(generationJobs.account_id,accountId),eq(generationJobs.request_id,requestId))))[0]?.id);
    }
    findConversation(accountId: string, id: string) { return new PgConversationsRepository(this.db).findOwned(accountId, id, false); }
}
