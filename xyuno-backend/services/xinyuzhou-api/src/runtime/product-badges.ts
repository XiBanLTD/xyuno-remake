import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ProductContext } from '../api/product/service.js';
import { legacyAsync } from '../api/failures.js';
import { PlayerBadges } from '../business/badges/service.js';
import { PgBadgeRepository } from '../data/repositories/badges.js';
type Connection = Database | PoolClient;
/** Product routes of the player's badges. Each runs on the request's own connection, inside the dispatch transaction. */
export const badgeMethods = {
    userBadges(this: unknown, client: Connection, { account, method, body }: ProductContext) {
        const badges = new PlayerBadges(new PgBadgeRepository(client));
        return legacyAsync(() => method === 'POST' ? badges.wear(account.id, body) : badges.list(account.id));
    },
};
