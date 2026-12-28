import { requireValue } from '../rules.js';
import { boundedPaging, tailPage, type BoundedPaging } from '../pagination.js';
/** Ticket detail returns the newest messages of the ticket; `message_cursor` is the id of the oldest message already held. */
const bounds = { limit: 100, max: 100 };
export function ticketMessagePaging(limit: string | null | undefined, cursor: string | null | undefined) {
    return boundedPaging(limit, cursor, bounds);
}
export interface TicketMessageSource<Row extends { id: string }> {
    ticketMessagePage(values: [ticketId: string, cursor: string | null, limit: number]): Promise<{ rows: Row[] }>;
    ticketMessageExists(values: [ticketId: string, id: string]): Promise<boolean>;
}
export async function ticketMessages<Row extends { id: string }>(repository: TicketMessageSource<Row>, ticketId: string, paging: BoundedPaging) {
    if (paging.cursor !== null)
        requireValue(await repository.ticketMessageExists([ticketId, paging.cursor]), 'invalid_pagination', 'Invalid cursor');
    const page = tailPage((await repository.ticketMessagePage([ticketId, paging.cursor, paging.limit + 1])).rows, paging.limit);
    return { messages: page.items, messages_has_more: page.has_more, messages_next_cursor: page.next_cursor };
}
