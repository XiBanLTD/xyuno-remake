import { desc, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as tables from '../schema/tables.js';
const messages = tables.productTicketMessages;
/** The newest `limit` messages of a ticket, newest first, strictly older than the boundary message when one is given. */
export async function ticketMessagePage(orm: NodePgDatabase, [ticketId, cursor, limit]: [ticketId: string, cursor: string | null, limit: number]) {
    const older = cursor === null ? sql`TRUE`
        : sql`(${messages.created_at},${messages.id}) < (SELECT b.created_at,b.id FROM product_ticket_messages b WHERE b.id=${sql.param(cursor)} AND b.ticket_id=${sql.param(ticketId)})`;
    return orm.select().from(messages).where(sql`${messages.ticket_id}=${sql.param(ticketId)} AND ${older}`).orderBy(desc(messages.created_at), desc(messages.id)).limit(limit);
}
export async function ticketMessageExists(orm: NodePgDatabase, [ticketId, id]: [ticketId: string, id: string]) {
    return (await orm.select({ id: messages.id }).from(messages).where(sql`${messages.ticket_id}=${sql.param(ticketId)} AND ${messages.id}=${sql.param(id)}`)).length > 0;
}
