import { and, asc, eq, gt, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { AccountsRepository } from '../../business/ports/accounts.js';
import { accountProfiles as accounts, profileFacts as facts } from '../schema/accounts.js';
import { contactPhones } from '../schema/contact-phones.js';
// Explicit projections preserve the original API shape when full schema fields grow.
const accountFields = { id: accounts.id, display: accounts.display, preferences: accounts.preferences, profile_settings: accounts.profile_settings, revision: accounts.revision };
const factFields = { id: facts.id, account_id: facts.account_id, category: facts.category, fact: facts.fact, source_message_ids: facts.source_message_ids, status: facts.status, revision: facts.revision, updated_at: facts.updated_at };
export class PgAccountsRepository implements AccountsRepository {
  private readonly orm;
  constructor(client: PoolClient) { this.orm = drizzle({ client }); }
  async lockAccount(id: string) {
    const [row] = await this.orm.select(accountFields).from(accounts).where(eq(accounts.id, id)).for('update');
    // A missing authenticated account is an internal failure in the legacy flow.
    if (!row) throw new TypeError('Authenticated account is missing');
    return row;
  }
  listFactPage(accountId: string, after: string | null, limit: number) {
    return this.orm.select(factFields).from(facts).where(and(eq(facts.account_id, accountId), ne(facts.status, 'deleted'), after === null ? undefined : gt(facts.id, after))).orderBy(asc(facts.id)).limit(limit);
  }
  async lockFact(accountId: string, id: string) {
    return (await this.orm.select(factFields).from(facts).where(and(eq(facts.id, id), eq(facts.account_id, accountId))).for('update'))[0];
  }
  async setContactPhone(id: string, phone: string | null) {
    if (phone === null) {
      await this.orm.delete(contactPhones).where(eq(contactPhones.account_id, id));
    } else {
      await this.orm.insert(contactPhones).values({ account_id: id, phone })
        .onConflictDoUpdate({ target: contactPhones.account_id, set: { phone } });
    }
  }
  async updatePreferences(id: string, preferences: Record<string, unknown>, display: Record<string, unknown>) {
    return (await this.orm.update(accounts).set({ preferences: sql`${JSON.stringify(preferences)}::jsonb`, display: sql`${JSON.stringify(display)}::jsonb`, revision: sql`${accounts.revision}+1` })
      .where(eq(accounts.id, id)).returning({ id: accounts.id, display: accounts.display, preferences: accounts.preferences, revision: accounts.revision }))[0];
  }
  async updateSettings(id: string, settings: Record<string, unknown>) {
    return (await this.orm.update(accounts).set({ profile_settings: sql`${JSON.stringify(settings)}::jsonb`, revision: sql`${accounts.revision}+1` })
      .where(eq(accounts.id, id)).returning({ settings: accounts.profile_settings, revision: accounts.revision }))[0];
  }
  async updateFact(id: string, fact: string, status: string) {
    return (await this.orm.update(facts).set({ fact, status, revision: sql`${facts.revision}+1`, updated_at: sql`now()` }).where(eq(facts.id, id)).returning(factFields))[0];
  }
}
