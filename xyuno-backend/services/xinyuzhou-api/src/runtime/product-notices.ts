import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import type { ProductContext } from '../api/product/service.js';
import type { BillingService } from './billing.js';
import { legacyAsync } from '../api/failures.js';
import { requireValue } from '../business/rules.js';
import { Notices } from '../business/notices/service.js';
import type { NoticeAccount, NoticeRewards } from '../business/ports/notices.js';
import { PgNoticeRepository } from '../data/repositories/notices.js';
type Connection = Database | PoolClient;
const POINT = 1_000_000;
interface Benefits { tiers: { id: string; name: string }[]; rewards: { limits: { timed_general: { limit: number } } } }
/** What a notice needs of the ledger. The caller supplies it lazily, so a deployment without billing still sends notices that carry no reward. */
interface Ledger {
    wallets: { readBenefits(options: { client: Connection }): Promise<unknown>; grantTimedFull(account: NoticeAccount, options: { operationId: string; amount: number; reason: string; metadata?: Record<string, unknown> }, options2: { client: Connection }): Promise<unknown> };
    credit(account: NoticeAccount, options: { client: Connection; operationId: string; amount: number; reason: string; metadata?: Record<string, unknown> }): Promise<unknown>;
}
/** The ledger side of a notice on the request's own transaction: a credit and the claim that proves it commit or roll back together. */
export function noticeRewards(ledger: () => Promise<Ledger>, client: Connection): NoticeRewards {
    return {
        async benefits() { const policy = await (await ledger()).wallets.readBenefits({ client }) as Benefits; return { tiers: policy.tiers.map(({ id, name }) => ({ id, name })), timedLimit: policy.rewards.limits.timed_general.limit }; },
        async credit(account, operation, points) { await (await ledger()).credit(account, { client, operationId: operation, amount: points * POINT, reason: 'notice_reward', metadata: { source: 'system_notice' } }); },
        async grantTimed(account, operation, points) { await (await ledger()).wallets.grantTimedFull(account, { operationId: operation, amount: points * POINT, reason: 'notice_reward', metadata: { source: 'system_notice' } }, { client }); },
    };
}
interface NoticeHost { billing?: BillingService | null; events: { channel: string } }
export const noticeMethods = {
    claimNotice(this: NoticeHost, client: Connection, { account, body }: ProductContext) {
        const notices = new Notices(new PgNoticeRepository(client, this.events.channel), noticeRewards(async () => { requireValue(this.billing, 'billing_unavailable', '账本服务未配置。', 'unavailable'); return this.billing as unknown as Ledger; }, client));
        return legacyAsync(() => notices.claim(account as NoticeAccount, body));
    },
};
