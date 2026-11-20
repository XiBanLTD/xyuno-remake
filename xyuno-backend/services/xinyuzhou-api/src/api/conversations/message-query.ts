import type { ConversationMessageQuery } from '../../business/ports/conversations.js';
export function conversationMessageQuery(search: URLSearchParams): ConversationMessageQuery {
    return { limit: search.get('limit'), after_seq: search.get('after_seq'), before_seq: search.get('before_seq'), latest: search.get('latest'), has_after_seq: search.has('after_seq'), has_before_seq: search.has('before_seq'), has_latest: search.has('latest') };
}
