import { randomUUID } from 'node:crypto';
import { adminFixture } from './admin-operations-fixture.mjs';
import { PgPaymentUnit } from '../../src/data/repositories/payments.js';
import { PgAppleUnit } from '../../src/data/repositories/apple.js';
import { AppleService } from '../../src/business/apple/service.js';
import { offlineVerifier } from '../../src/runtime/apple.js';
import { paymentScope } from '../../src/runtime/payment-scope.js';
import { appleChain, APPLE_BUNDLE, transaction } from './apple-fixtures.mjs';
export const P = 1_000_000;
/**
 * The Apple use cases on a real database against a certificate chain generated for this run. Nothing is read from Apple: signed
 * transactions and notifications are produced by `receipt` and `notice` with the chain's leaf key.
 */
export async function appleStack(t, { schema = 'apple_case', environment = 'Sandbox', reviewAccounts = [], newOrders = true } = {}) {
  const f = await adminFixture(t, { schema });
  const chain = appleChain();
  const config = Object.freeze({ bundleId: APPLE_BUNDLE, environment, issuerId: randomUUID(), keyId: 'ABCDE12345', privateKeyFile: '/nonexistent', rootFingerprint: chain.rootFingerprint,
    rootPem: chain.rootPem, orderTtlSeconds: 1800, newOrders, reviewAccounts });
  const rest = paymentScope(f.billing);
  const state = { ledgerFails: false };
  const wrapped = connection => {
    const scope = rest(connection), credit = scope.ledger.credit;
    return { ...scope, ledger: { ...scope.ledger, credit: async (...args) => { if (state.ledgerFails) throw new Error('ledger unavailable'); return credit(...args); } } };
  };
  const unit = new PgAppleUnit(f.db, f.billing.schema, wrapped);
  const payUnit = new PgPaymentUnit(f.db, f.billing.schema, wrapped);
  const service = new AppleService(unit, config, offlineVerifier(config));
  const stack = {
    ...f, chain, config, unit, payUnit, service, state,
    newAccount: async (id = 'acc_' + randomUUID(), tenant = 't') => {
      await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,'{}') ON CONFLICT DO NOTHING", [id, tenant, 'up-' + id]);
      return { id, tenant_id: tenant, upstream_user_id: 'up-' + id, product_status: 'active' };
    },
    /** A priced offer and, unless `product` is null, its App Store product. */
    offer: async (sku, { product = 'com.example.points.' + sku, membership = false, mapped = true, ...extra } = {}) => {
      await payUnit.transaction(s => s.payments.saveOffer({ tenant_id: '*', sku, revision: 1, kind: membership ? 'membership' : 'credits', name: sku, amount_minor: 600, base_points: membership ? 0 : 6,
        first_bonus_points: membership ? 0 : 2, regular_bonus_points: membership ? 0 : 1, days: membership ? 30 : null, channels: [], enabled: true, updated_by: 'boss', ...extra }));
      if (product && mapped) await unit.transaction(s => s.apple.saveOffer({ tenant_id: '*', sku, revision: 1, apple_product_id: product, enabled: true, updated_by: 'boss' }));
      return product;
    },
    create: (account, sku, { membership = false, revision, client = 'ios', channel = 'apple' } = {}) => unit.transaction(async s => {
      const offer = await s.payments.offer(account.tenant_id, sku);
      const history = await s.payments.history(account.id, sku, (await s.apple.reusable(account.id, sku))?.id ?? '');
      const first = !history.some(h => !h.ordinary_pending && (h.status !== 'cancelled' || !!h.review));
      const quote = revision ?? (offer.revision + (offer.kind === 'credits' && offer.first_bonus_points > 0 && !first ? 2 ** 52 : 0));
      return service.createOrder(s, account, { sku, expected_revision: quote, payment: { channel, client } }, membership);
    }),
    /** The signed StoreKit transaction for an order; `overrides` change the transaction before it is signed. */
    receipt: (orderId, overrides = {}, header = {}) => chain.jws(transaction(orderId, overrides), header),
    notice: (type, tx, { uuid = randomUUID(), subtype, signedDate = Date.now(), signTx = true, other } = {}) => chain.jws({ notificationType: type, ...(subtype ? { subtype } : {}), notificationUUID: uuid, signedDate,
      data: { environment: tx?.environment ?? 'Sandbox', bundleId: APPLE_BUNDLE, ...(tx ? { signedTransactionInfo: signTx ? chain.jws(tx) : 'x.y.z' } : {}) }, ...other }),
    row: async id => (await f.db.query('SELECT order_id,transaction_id,delivered_at,revoked_at,review,failures,token::text,tx_environment FROM apple_orders WHERE order_id=$1', [id])).rows[0],
    order: async id => (await f.db.query('SELECT id,status,paid_at,payment_mode FROM product_orders WHERE id=$1', [id])).rows[0],
    reviews: async (where = 'true') => (await f.db.query(`SELECT order_id,peer_order_id,kind,channel,status,evidence FROM payment_reviews WHERE ${where} ORDER BY created_at,order_id`)).rows,
    notifications: async () => (await f.db.query('SELECT notification_uuid,notification_type,order_id,outcome FROM apple_notifications ORDER BY processed_at,notification_uuid')).rows,
    credits: async id => (await f.db.query(`SELECT count(*)::int n,coalesce(sum(amount),0)::bigint amount FROM ${f.billing.schema}.entries WHERE operation_id=$1`, ['adjust:order:' + id])).rows[0],
    balance: async a => Number((await f.billing.wallet(a)).balance),
  };
  return stack;
}
