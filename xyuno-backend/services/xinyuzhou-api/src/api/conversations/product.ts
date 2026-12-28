import type { ConversationAccount } from '../../business/ports/conversations.js';
import type { ConversationProductService } from '../../business/conversations/product.js';
import { legacyAsync } from '../failures.js';
export function routeConversationProduct(service: ConversationProductService, input: {
    account: ConversationAccount;
    method: string;
    path: string;
    body: unknown;
    requestId: unknown;
    url?: URL;
}) {
    const match = input.path.match(/^\/conversations\/([^/]+)\/(read|shares)$/), shared = input.path.match(/^\/shares\/([^/]+)$/);
    if (!match && !shared)
        return undefined;
    const target = shared ? { kind: 'share' as const, id: shared[1] } : { kind: match![2] as 'read' | 'shares', id: match![1] };
    const listing = { limit: input.url?.searchParams.get('limit') ?? null, cursor: input.url?.searchParams.get('cursor') ?? null };
    return legacyAsync(() => service.execute({ ...input, listing, target }));
}
