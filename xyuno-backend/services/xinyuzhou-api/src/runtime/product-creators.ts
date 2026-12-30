import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ProductContext } from '../api/product/service.js';
import type { BillingService } from './billing.js';
import { legacyAsync } from '../api/failures.js';
import { requireValue } from '../business/rules.js';
import { CreatorCenter } from '../business/creators/center.js';
import { PgCreatorCenterRepository } from '../data/repositories/creator-center.js';
type Connection = Database | PoolClient;
interface CreatorHost { billing?: BillingService | null }
/** A key that is present counts, even empty: `days` together with `from` or `to` is a mistake, not a default. */
const parameters = (query: URLSearchParams) => Object.fromEntries(query.entries()) as Record<string, string | undefined>;
/** The creator's own center and work analysis (batch 5, F2). Each reads on the request's connection and for the account that asks. */
export const creatorMethods = {
    creatorCenter(this: CreatorHost, client: Connection, { account, query }: ProductContext) {
        return legacyAsync(() => {
            requireValue(this.billing, 'billing_unavailable', '账本服务未配置。', 'unavailable');
            const { range, page } = parameters(query);
            return new CreatorCenter(new PgCreatorCenterRepository(client, this.billing.schema)).center(account.id, { range, page });
        });
    },
    workAnalysis(this: CreatorHost, client: Connection, { account, params, query }: ProductContext) {
        return legacyAsync(() => {
            const { days, from, to } = parameters(query);
            return new CreatorCenter(new PgCreatorCenterRepository(client, null)).analysis(account.id, params[0], { days, from, to });
        });
    },
};
