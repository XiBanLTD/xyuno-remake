import type { PoolClient } from 'pg';
import { BusinessError } from '../business/rules.js';
import type { RegistrationEffects } from '../business/ports/email.js';
import { PgRegistrationFacts } from '../data/repositories/registration.js';
import type { BillingService } from './billing.js';
import type { ProductService } from './product.js';
import { paymentLedger } from './payment-scope.js';
const invalidFriend = () => new BusinessError('invalid', 'invalid_friend_code', '好友码无效，请核对后重试。');
/**
 * Registration's own transaction also binds the friend code and grants the registration gift. Both are keyed by the new account,
 * and both run on the registration's connection: a failure leaves no account behind, never an account without its gift.
 */
export function registrationEffects(billing: BillingService, product: ProductService): RegistrationEffects {
    return {
        async registered(handle, account, friendCode) {
            const client = handle as PoolClient;
            if (friendCode) {
                // The code must name an active account of the registrant's tenant; anything else is "no such code".
                if (!/^[a-f0-9]{12}$/.test(friendCode) || await new PgRegistrationFacts(client).inviterTenant(friendCode) !== account.tenant_id) throw invalidFriend();
                try { await product.inviteBind(client, { account: { ...account, grants: [] } as never, method: 'POST', body: { code: friendCode }, params: [] }); }
                catch (error) {
                    if (error instanceof Error && 'status' in error && typeof error.status === 'number' && error.status >= 400 && error.status < 500) throw invalidFriend();
                    throw error;
                }
            }
            const { benefits } = await billing.wallets.benefitPolicies({ client });
            if (benefits.opening > 0)
                await paymentLedger(billing, client).reward({ ...account, product_status: 'active' }, { source: 'registration', operationId: 'reward:registration:' + account.id, points: benefits.opening, reason: 'registration_gift', metadata: { account_id: account.id } });
        },
    };
}
