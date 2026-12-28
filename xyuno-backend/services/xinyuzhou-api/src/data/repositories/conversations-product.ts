import { drizzle } from 'drizzle-orm/node-postgres';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { conversationShares, conversationReads, conversations, messages as messageTable } from '../schema/tables.js';
import type { ConversationsProductRepository } from '../../business/ports/conversations-product.js';
export class PgConversationsProductRepository implements ConversationsProductRepository {
    private readonly orm;
    constructor(client: PoolClient) { this.orm = drizzle({ client }); }
    async findShare(id: string) { return (await this.orm.select().from(conversationShares).where(and(eq(conversationShares.id,id),eq(conversationShares.active,true))))[0]; }
    async withdrawShare(id: string) { await this.orm.update(conversationShares).set({active:false}).where(eq(conversationShares.id,id)); }
    async findConversation(accountId: string, id: string) { return (await this.orm.select().from(conversations).where(and(eq(conversations.id,id),eq(conversations.account_id,accountId))))[0]; }
    async findMessage(id: unknown, conversationId: string) { return (await this.orm.select({seq:messageTable.seq}).from(messageTable).where(and(eq(messageTable.id,sql`${sql.param(id)}`),eq(messageTable.conversation_id,conversationId),eq(messageTable.active,true))))[0]; }
    async markRead(accountId: string, conversationId: string, seq: number) { return (await this.orm.insert(conversationReads).values({account_id:accountId,conversation_id:conversationId,through_seq:seq}).onConflictDoUpdate({target:[conversationReads.account_id,conversationReads.conversation_id],set:{through_seq:sql`GREATEST(${conversationReads.through_seq},${seq})`}}).returning())[0]; }
    listShares(accountId: string, conversationId: string, cursor: string | null, limit: number) {
        const older = cursor === null ? sql`TRUE`
            : sql`(${conversationShares.created_at},${conversationShares.id}) < (SELECT b.created_at,b.id FROM conversation_shares b WHERE b.id=${sql.param(cursor)} AND b.account_id=${sql.param(accountId)} AND b.conversation_id=${sql.param(conversationId)})`;
        return this.orm.select({id:conversationShares.id,title:conversationShares.title,created_at:conversationShares.created_at}).from(conversationShares).where(and(eq(conversationShares.account_id,accountId),eq(conversationShares.conversation_id,conversationId),eq(conversationShares.active,true),older)).orderBy(desc(conversationShares.created_at),desc(conversationShares.id)).limit(limit);
    }
    async shareExists(accountId: string, conversationId: string, id: string) { return (await this.orm.select({id:conversationShares.id}).from(conversationShares).where(and(eq(conversationShares.id,id),eq(conversationShares.account_id,accountId),eq(conversationShares.conversation_id,conversationId)))).length > 0; }
    sharedMessages(conversationId: string, ids: unknown[]) { return this.orm.select({id:messageTable.id,role:messageTable.role,content:messageTable.content,created_at:messageTable.created_at}).from(messageTable).where(and(eq(messageTable.conversation_id,conversationId),sql`${messageTable.id}=ANY(${sql.param(ids)}::text[])`,eq(messageTable.active,true))).orderBy(asc(messageTable.seq)); }
    async createShare(id: string, accountId: string, conversationId: string, title: string, messages: unknown) { return (await this.orm.insert(conversationShares).values({id,account_id:accountId,conversation_id:conversationId,title,messages:sql`${JSON.stringify(messages)}`}).returning({id:conversationShares.id,title:conversationShares.title,created_at:conversationShares.created_at}))[0]; }
}
