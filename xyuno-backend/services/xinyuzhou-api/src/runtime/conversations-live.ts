import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgConversationLiveRepository } from '../data/repositories/conversations-live.js';
import { ConversationLiveService } from '../business/conversations/live.js';
import type { LiveAccount, LiveJobs, LiveProduct, LiveScope, LiveUnit } from '../business/ports/conversations-live.js';
import { createConversationSockets } from '../api/conversations/socket.js';
import { ruleAsync } from '../api/conversations/legacy-errors.js';
interface LegacyProduct {
    enforce(account: LiveAccount, options?: Parameters<LiveProduct['enforce']>[1] & {
        client?: PoolClient;
    }): Promise<unknown>;
}
export function businessSockets({ db, identity, jobs, ready, product, managed = false }: {
    db: Database;
    identity: Parameters<typeof createConversationSockets>[0]['identity'];
    jobs: LiveJobs;
    ready: Promise<unknown>;
    product?: LegacyProduct;
    managed?: boolean;
}) {
    const scope = (client?: PoolClient): LiveScope => ({ repository: new PgConversationLiveRepository(client || db), ...(product ? { product: { enforce: (account: LiveAccount, options?: Parameters<LiveProduct['enforce']>[1]) => ruleAsync(() => product.enforce(account, client ? { ...options, client } : options)) } } : {}) });
    const unit: LiveUnit = { ...scope(), transaction: run => db.transaction(client => run(scope(client))) };
    const live = new ConversationLiveService(unit, { get:managed && jobs.get ? (...args) => ruleAsync(() => jobs.get!(...args)) : undefined, enqueue: (...args) => ruleAsync(() => jobs.enqueue(...args)), cancel: (...args) => ruleAsync(() => jobs.cancel(...args)), watch: (...args) => jobs.watch(...args) });
    return createConversationSockets({ identity, live, ready });
}
