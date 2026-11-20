import { and, eq, sql } from 'drizzle-orm';
import { Database, databaseError } from '../database.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { messages, conversations } from '../schema/tables.js';
export class PgVoicesRepository {
    constructor(private readonly db: Database) { }
    async message(accountId: string, messageId: unknown, conversationId: unknown) {
        const client = await this.db.connect();
        try { const orm = drizzle({ client }); return (await orm.select({ content: messages.content }).from(messages)
            .innerJoin(conversations, eq(conversations.id, messages.conversation_id))
            .where(and(eq(messages.id, sql`${sql.param(messageId)}`), eq(conversations.id, sql`${sql.param(conversationId)}`), eq(conversations.account_id, accountId))))[0]; }
        catch (error) { throw databaseError(error, 'query'); }
        finally { client.release(); }
    }
}
