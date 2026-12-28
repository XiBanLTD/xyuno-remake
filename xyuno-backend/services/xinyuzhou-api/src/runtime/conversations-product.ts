import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ConversationAccount } from '../business/ports/conversations.js';
import type { ConversationsProductScope } from '../business/ports/conversations-product.js';
import { PgConversationsProductRepository } from '../data/repositories/conversations-product.js';
import { ConversationProductService } from '../business/conversations/product.js';
import { routeConversationProduct } from '../api/conversations/product.js';
import { ruleAsync } from '../api/conversations/legacy-errors.js';
import { mutation } from './transactions.js';
interface LegacyProduct {
    account(client: PoolClient, id: string): Promise<unknown>;
    enforce(account: ConversationAccount, options: {
        client: PoolClient;
        kind?: string;
    }): Promise<{
        youth_enabled: boolean;
    }>;
    blocked(client: PoolClient, accountId: string, otherId: string): Promise<boolean>;
}
export function conversationProduct(input: {
    db: Database;
    product: LegacyProduct;
    account: ConversationAccount;
    method: string;
    path: string;
    body: unknown;
    requestId: unknown;
    url?: URL;
}) {
    const { db, product } = input;
    const scope = (client: PoolClient): ConversationsProductScope => ({ repository: new PgConversationsProductRepository(client), product: {
            account: id => ruleAsync(() => product.account(client, id)),
            enforce: (account, options) => ruleAsync(() => product.enforce(account, { ...options, client })),
            blocked: (accountId, otherId) => ruleAsync(() => product.blocked(client, accountId, otherId)),
        } });
    const service = new ConversationProductService({ transaction: run => db.transaction(client => run(scope(client))), mutation: async (account, key, request, run) => await mutation(db, account, key, request, (client: PoolClient) => run(scope(client))) });
    return routeConversationProduct(service, input);
}
