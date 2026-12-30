import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { appleStack, P } from '../helpers/apple-stack.mjs';
import { appleNotify } from '../../src/api/payments/apple-notify.js';
import { transaction } from '../helpers/apple-fixtures.mjs';
// Batch 7 (E3): Apple in-app purchase on a real database, against signed transactions made from a chain generated for this run.
const code = promise => promise.then(() => undefined, error => error.code);
const WHITELIST = ['reason', 'channel', 'merchant', 'out_trade_no', 'transaction_id', 'expected_total', 'observed_total', 'order_status', 'delivered', 'trade_state', 'observed_at', 'peer_order_id'];
async function ready(t, schema, options) {
  const s = await appleStack(t, { schema, ...options }), a = await s.newAccount(), product = await s.offer('pack6');
  return { s, a, product };
}
test('an order is made once, paid by one verified transaction, and every replay changes nothing', async t => {
  const { s, a, product } = await ready(t, 'apple_flow');
  const catalog = await s.unit.transaction(sc => s.service.catalog(sc, a, false));
  assert.deepEqual(catalog.items.map(i => [i.sku, i.channels, i.apple_product_id, i.points, i.bonus_points, i.first_recharge]), [['pack6', ['apple'], product, 8, 2, true]]);
  const { apple_order: id } = await s.create(a, 'pack6');
  assert.match(id, /^order_[0-9a-f]{32}$/);
  assert.equal((await s.create(a, 'pack6')).apple_order, id, 'a retried request returns the open order');
  assert.equal((await s.db.query("SELECT count(*)::int n FROM product_orders WHERE payment_mode='apple'")).rows[0].n, 1);
  const prepared = await s.unit.transaction(sc => s.service.prepare(sc, a, id));
  assert.deepEqual([prepared.kind, prepared.product, prepared.order, prepared.amount, prepared.status, prepared.channel], ['storekit', product, id, 600, 'awaiting_payment', 'apple']);
  assert.equal((await s.row(id)).transaction_id, null, 'nothing is recorded before a transaction arrives');
  const receipt = s.receipt(id, { productId: product }), transactionId = JSON.parse(Buffer.from(receipt.split('.')[1], 'base64url')).transactionId;
  assert.deepEqual(await s.service.submit(a, id, { receipt }), { status: 'paid', kind: 'points' });
  assert.equal(await s.balance(a), 8 * P);
  assert.deepEqual(await s.credits(id), { n: 1, amount: String(8 * P) });
  assert.deepEqual(await s.service.submit(a, id, { receipt }), { status: 'paid', kind: 'points' });
  assert.deepEqual(await s.credits(id), { n: 1, amount: String(8 * P) }, 'the replay does not credit again');
  const row = await s.row(id);
  assert.deepEqual([row.transaction_id, row.tx_environment, !!row.delivered_at, row.review], [transactionId, 'Sandbox', true, null]);
  assert.equal((await s.order(id)).status, 'paid');
  const done = await s.unit.transaction(sc => s.service.read(sc, a.id, id));
  assert.deepEqual([done.status, done.payment_review_pending, done.channel, done.kind], ['paid', false, 'apple', undefined]);
  // The first gift went with the first paid order; a second order of the pack gets the regular bonus.
  const { apple_order: second } = await s.create(a, 'pack6');
  assert.notEqual(second, id);
  await s.service.submit(a, second, { receipt: s.receipt(second, { productId: product }) });
  assert.equal(await s.balance(a), 8 * P + 7 * P);
  assert.equal(((await s.unit.transaction(sc => s.service.catalog(sc, a, false))).items[0]).bonus_points, 1);
});
test('a purchase of another pack, a stale quote and a closed channel are refused before an order exists', async t => {
  const { s, a } = await ready(t, 'apple_create');
  await s.offer('off', { product: 'com.example.off', enabled: false });
  await s.offer('plain', { mapped: false });
  await s.offer('card', { membership: true, product: 'com.example.card' });
  const refused = (sku, extra) => code(s.create(a, sku, extra));
  assert.equal(await refused('pack6', { revision: 99 }), 'quote_changed');
  assert.equal(await refused('off'), 'quote_changed');
  assert.equal(await refused('plain'), 'quote_changed', 'an offer without an App Store product is not sold through Apple');
  assert.equal(await code(s.unit.transaction(sc => s.service.createOrder(sc, a, { sku: 'missing', expected_revision: 1, payment: { channel: 'apple', client: 'ios' } }, false))), 'quote_changed');
  assert.equal(await refused('pack6', { client: 'android' }), 'offer_changed');
  assert.equal(await refused('pack6', { channel: 'wechat' }), 'offer_changed');
  assert.equal(await code(s.unit.transaction(sc => s.service.createOrder(sc, a, { sku: 'pack6', expected_revision: 1, payment: { channel: 'apple', client: 'ios' }, extra: 1 }, false))), 'unknown_field');
  assert.equal(await code(s.unit.transaction(sc => s.service.createOrder(sc, a, { sku: 'card', expected_revision: 1, payment: { channel: 'apple', client: 'ios' } }, false))), 'quote_changed', 'a month card is not bought as a pack');
  assert.equal((await s.db.query("SELECT count(*)::int n FROM product_orders WHERE payment_mode='apple'")).rows[0].n, 0);
  const closed = await appleStack(t, { schema: 'apple_closed', newOrders: false }), b = await closed.newAccount();
  await closed.offer('pack6');
  assert.equal(await code(closed.create(b, 'pack6')), 'offer_changed');
  assert.deepEqual((await closed.unit.transaction(sc => closed.service.catalog(sc, b, false))).items.map(i => i.channels), [[]], 'the catalog still lists it, but nothing can be bought');
});
test('a signature that does not hold, a foreign order and a wrong identity change nothing', async t => {
  const { s, a, product } = await ready(t, 'apple_refuse');
  const b = await s.newAccount(), { apple_order: id } = await s.create(a, 'pack6');
  const good = s.receipt(id, { productId: product }), [h, p, g] = good.split('.');
  const edited = Buffer.from(JSON.stringify({ ...transaction(id, { productId: product }), price: 1 })).toString('base64url');
  const before = await s.row(id);
  for (const [name, input, expected] of [
    ['edited payload', { receipt: `${h}.${edited}.${g}` }, 'invalid_signature'], ['edited signature', { receipt: `${h}.${p}.${g.slice(0, -2)}AA` }, 'invalid_signature'],
    ['another chain', { receipt: (await import('../helpers/apple-fixtures.mjs')).appleChain().jws(transaction(id, { productId: product })) }, 'invalid_signature'],
    ['not a string', { receipt: 5 }, 'invalid_receipt'], ['empty', { receipt: '' }, 'invalid_receipt'], ['unknown field', { receipt: good, extra: 1 }, 'unknown_field'],
    ['wrong bundle', { receipt: s.receipt(id, { productId: product, bundleId: 'com.other.app' }) }, 'apple_bundle_mismatch'],
    ['production transaction on a sandbox server', { receipt: s.receipt(id, { productId: product, environment: 'Production' }) }, 'apple_environment_mismatch'],
    ['a token that names another order', { receipt: s.receipt(id, { productId: product, appAccountToken: randomUUID() }) }, 'not_found'],
    ['a transaction id that is not a number', { receipt: s.receipt(id, { productId: product, transactionId: 'abc' }) }, 'invalid_transaction'],
  ]) assert.equal(await code(s.service.submit(a, id, input)), expected, name);
  assert.deepEqual(await s.row(id), before, 'no refusal wrote anything');
  assert.equal(await code(s.service.submit(b, id, { receipt: good })), 'not_found', 'another player cannot touch the order');
  assert.equal(await code(s.service.submit(a, 'order_' + 'f'.repeat(32), { receipt: good })), 'not_found');
  assert.equal(await code(s.service.submit(a, 'not-an-order', { receipt: good })), 'not_found');
  assert.deepEqual(await s.row(id), before);
  assert.equal(await s.balance(a), 0);
  assert.deepEqual(await s.service.submit(a, id, { receipt: good }), { status: 'paid', kind: 'points' }, 'the real receipt still pays');
});
test('a transaction that does not match its order holds the order for a person and is never fixed up', async t => {
  const { s, a, product } = await ready(t, 'apple_hold');
  const cases = [['apple_type_mismatch', { type: 'Auto-Renewable Subscription' }, 'discrepancy'], ['apple_product_mismatch', { productId: 'com.example.other' }, 'discrepancy']];
  for (const [reason, overrides, kind] of cases) {
    const account = await s.newAccount(), { apple_order: id } = await s.create(account, 'pack6');
    assert.equal(await code(s.service.submit(account, id, { receipt: s.receipt(id, { productId: product, ...overrides }) })), 'payment_review_pending', reason);
    assert.equal(await s.balance(account), 0);
    assert.equal((await s.row(id)).review, reason);
    assert.equal((await s.order(id)).status, 'pending');
    const [review] = await s.reviews(`order_id='${id}'`);
    assert.deepEqual([review.kind, review.channel, review.status, review.evidence.reason, review.evidence.out_trade_no, review.evidence.expected_total], [kind, 'apple', 'pending', reason, id, 600]);
    assert.ok(Object.keys(review.evidence).every(key => WHITELIST.includes(key)), 'only white-listed evidence: ' + Object.keys(review.evidence));
    assert.equal(await code(s.service.submit(account, id, { receipt: s.receipt(id, { productId: product }) })), 'payment_review_pending', 'the right receipt cannot pay a held order');
    assert.equal(await s.balance(account), 0);
    assert.equal(await code(s.unit.transaction(sc => s.service.prepare(sc, account, id))), 'payment_review_pending');
    assert.equal((await s.unit.transaction(sc => s.service.read(sc, account.id, id))).payment_review_pending, true);
    assert.equal((await s.reviews(`order_id='${id}'`)).length, 1, 'one ticket per kind');
  }
});
test('a Production server delivers a Sandbox purchase only for a listed review account', async t => {
  const listed = 'acc_' + randomUUID();
  const s = await appleStack(t, { schema: 'apple_review', environment: 'Production', reviewAccounts: [listed] });
  const product = await s.offer('pack6'), reviewer = await s.newAccount(listed), stranger = await s.newAccount();
  const pay = async (account, environment) => { const { apple_order: id } = await s.create(account, 'pack6'); return [id, await code(s.service.submit(account, id, { receipt: s.receipt(id, { productId: product, environment }) }))]; };
  const [held, outcome] = await pay(stranger, 'Sandbox');
  assert.equal(outcome, 'payment_review_pending');
  assert.equal(await s.balance(stranger), 0);
  assert.deepEqual((await s.reviews(`order_id='${held}'`)).map(r => [r.kind, r.channel, r.evidence.reason, r.evidence.trade_state]), [['apple_sandbox_unlisted', 'apple', 'apple_sandbox_unlisted', 'Sandbox']]);
  assert.equal((await s.row(held)).tx_environment, 'Sandbox');
  const [paid, ok] = await pay(reviewer, 'Sandbox');
  assert.equal(ok, undefined);
  assert.equal(await s.balance(reviewer), 8 * P);
  assert.equal((await s.row(paid)).tx_environment, 'Sandbox', 'the listed order is delivered and marked as a Sandbox one for reconciliation');
  const [real, real2] = await pay(await s.newAccount(), 'Production');
  assert.equal(real2, undefined);
  assert.equal((await s.row(real)).tx_environment, 'Production');
});
test('one Apple transaction belongs to one order: a second id on an order, or a claimed id on another, holds every order involved', async t => {
  const { s, a, product } = await ready(t, 'apple_contest');
  const b = await s.newAccount(), { apple_order: first } = await s.create(a, 'pack6'), { apple_order: second } = await s.create(b, 'pack6');
  const tx1 = { productId: product, transactionId: '2000000001' };
  await s.service.submit(a, first, { receipt: s.receipt(first, tx1) });
  // The same transaction id, now claimed for another order: both are held, nothing more is delivered.
  assert.equal(await code(s.service.submit(b, second, { receipt: s.receipt(second, tx1) })), 'payment_review_pending');
  assert.deepEqual([(await s.row(first)).review, (await s.row(second)).review], ['apple_transaction_conflict', 'apple_transaction_conflict']);
  assert.equal(await s.balance(a), 8 * P, 'the delivered order keeps its credit');
  assert.equal(await s.balance(b), 0);
  assert.deepEqual((await s.reviews()).map(r => [r.order_id === first ? 'first' : 'second', r.peer_order_id === first ? 'first' : r.peer_order_id === second ? 'second' : null, r.kind]).sort(),
    [['first', 'second', 'trade_contested'], ['second', 'first', 'trade_contested']]);
  // A different transaction id on an order that already has one.
  const c = await s.newAccount(), { apple_order: third } = await s.create(c, 'pack6');
  await s.service.submit(c, third, { receipt: s.receipt(third, { productId: product, transactionId: '2000000002' }) });
  assert.equal(await code(s.service.submit(c, third, { receipt: s.receipt(third, { productId: product, transactionId: '2000000003' }) })), 'payment_review_pending');
  assert.equal((await s.row(third)).review, 'apple_transaction_conflict');
  assert.equal(await s.balance(c), 8 * P);
});
test('a failure while crediting rolls back the record of the transaction, so the same receipt can be sent again', async t => {
  const { s, a, product } = await ready(t, 'apple_atomic');
  const { apple_order: id } = await s.create(a, 'pack6'), receipt = s.receipt(id, { productId: product });
  s.state.ledgerFails = true;
  await assert.rejects(s.service.submit(a, id, { receipt }), /ledger unavailable/);
  s.state.ledgerFails = false;
  assert.deepEqual([(await s.row(id)).transaction_id, (await s.order(id)).status, await s.balance(a)], [null, 'pending', 0]);
  assert.deepEqual(await s.service.submit(a, id, { receipt }), { status: 'paid', kind: 'points' });
  assert.equal(await s.balance(a), 8 * P);
});
test('two receipts for one order sent at once deliver once', async t => {
  const { s, a, product } = await ready(t, 'apple_race');
  const { apple_order: id } = await s.create(a, 'pack6'), receipt = s.receipt(id, { productId: product });
  const results = await Promise.allSettled([s.service.submit(a, id, { receipt }), s.service.submit(a, id, { receipt }), s.service.submit(a, id, { receipt })]);
  for (const r of results) if (r.status === 'rejected') assert.match(r.reason.message, /lock|timeout|canceling/i, 'only a lock timeout may refuse a duplicate');
  assert.ok(results.some(r => r.status === 'fulfilled'));
  assert.deepEqual(await s.credits(id), { n: 1, amount: String(8 * P) });
  assert.equal(await s.balance(a), 8 * P);
});
test('a month card extends the term once and a second purchase continues it', async t => {
  const s = await appleStack(t, { schema: 'apple_card' }), a = await s.newAccount(), product = await s.offer('card30', { membership: true });
  const buy = async () => { const { apple_order: id } = await s.create(a, 'card30', { membership: true }); const receipt = s.receipt(id, { productId: product, type: 'Non-Renewing Subscription' }), r = await s.service.submit(a, id, { receipt }); await s.service.submit(a, id, { receipt }); return [id, r]; };
  const [one, r1] = await buy();
  assert.deepEqual(r1, { status: 'paid', kind: 'membership' });
  const term = async () => (await s.db.query("SELECT order_id,starts_at,expires_at FROM product_entitlements WHERE account_id=$1 AND kind='membership' ORDER BY expires_at", [a.id])).rows;
  const [first] = await term();
  assert.equal(first.order_id, one);
  assert.ok(Math.abs(+first.expires_at - +first.starts_at - 30 * 86400_000) < 2000);
  const [two] = await buy();
  const terms = await term();
  assert.deepEqual(terms.map(r => r.order_id), [one, two], 'the replay of a receipt added no term');
  assert.ok(Math.abs(+terms[1].expires_at - +terms[0].expires_at - 30 * 86400_000) < 2000, 'the second card continues the first');
  assert.equal(await s.balance(a), 0, 'a month card moves no points when no opening gift is configured');
});
async function notified(s, notice) { return s.service.acceptNotification({ signedPayload: notice }); }
test('a purchase notification delivers like the client receipt, and a replay of the notification changes nothing', async t => {
  const { s, a, product } = await ready(t, 'apple_notify');
  const { apple_order: id } = await s.create(a, 'pack6'), tx = transaction(id, { productId: product }), uuid = randomUUID();
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', tx, { uuid })), 'accepted');
  assert.equal(await s.balance(a), 8 * P);
  assert.deepEqual((await s.notifications()).map(n => [n.notification_uuid, n.notification_type, n.order_id, n.outcome]), [[uuid, 'ONE_TIME_CHARGE', id, 'settled']]);
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', tx, { uuid })), 'accepted');
  assert.equal((await s.notifications()).length, 1);
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', tx)), 'accepted');
  assert.deepEqual((await s.notifications()).map(n => n.outcome), ['settled', 'replay'], 'a new notification of a delivered transaction is a replay');
  assert.deepEqual(await s.credits(id), { n: 1, amount: String(8 * P) });
  assert.deepEqual(await s.service.submit(a, id, { receipt: s.receipt(id, { productId: product, transactionId: tx.transactionId }) }), { status: 'paid', kind: 'points' });
  assert.deepEqual(await s.credits(id), { n: 1, amount: String(8 * P) });
});
test('notifications that are not for this server, not signed, or not about a purchase are recorded or refused without touching an order', async t => {
  const { s, a, product } = await ready(t, 'apple_other');
  const { apple_order: id } = await s.create(a, 'pack6'), tx = transaction(id, { productId: product });
  assert.equal(await notified(s, 'a.b.c'), 'unauthorized');
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', tx).slice(0, -3) + 'AAA'), 'unauthorized');
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', tx, { signTx: false })), 'unauthorized', 'a transaction inside that does not verify refuses the whole notification');
  assert.equal(await s.service.acceptNotification(null), 'malformed');
  assert.equal(await s.service.acceptNotification({ signedPayload: 3 }), 'malformed');
  assert.equal(await s.service.acceptNotification({ signedPayload: s.notice('TEST', undefined, { uuid: 'not-a-uuid' }) }), 'malformed');
  assert.equal(await notified(s, s.notice('TEST', undefined)), 'accepted');
  assert.equal(await notified(s, s.notice('CONSUMPTION_REQUEST', tx)), 'accepted');
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', transaction('order_' + 'a'.repeat(32), { productId: product }))), 'accepted');
  assert.equal(await notified(s, s.notice('ONE_TIME_CHARGE', { ...tx, bundleId: 'com.other.app' })), 'accepted');
  assert.deepEqual((await s.notifications()).map(n => [n.notification_type, n.outcome]), [['TEST', 'ignored'], ['CONSUMPTION_REQUEST', 'ignored'], ['ONE_TIME_CHARGE', 'unmatched'], ['ONE_TIME_CHARGE', 'ignored']]);
  assert.deepEqual([(await s.row(id)).transaction_id, await s.balance(a)], [null, 0]);
});
test('a refund is recorded and never taken back: before delivery the order closes, after it a person decides', async t => {
  const { s, a, product } = await ready(t, 'apple_refund');
  const b = await s.newAccount(), { apple_order: delivered } = await s.create(a, 'pack6'), { apple_order: early } = await s.create(b, 'pack6');
  await s.service.submit(a, delivered, { receipt: s.receipt(delivered, { productId: product }) });
  const paid = transaction(delivered, { productId: product, revocationDate: Date.now(), revocationReason: 0 });
  const tx = { ...paid, transactionId: (await s.row(delivered)).transaction_id };
  assert.equal(await notified(s, s.notice('REFUND', tx)), 'accepted');
  assert.equal(await s.balance(a), 8 * P, 'the credit stays');
  assert.deepEqual([(await s.order(delivered)).status, !!(await s.row(delivered)).revoked_at, (await s.row(delivered)).review], ['paid', true, 'apple_refund']);
  assert.deepEqual((await s.reviews(`order_id='${delivered}'`)).map(r => [r.kind, r.channel, r.evidence.delivered]), [['refund_signal', 'apple', true]]);
  const view = await s.unit.transaction(sc => s.service.read(sc, a.id, delivered));
  assert.deepEqual([view.status, view.payment_review_pending], ['awaiting_payment', true]);
  // Revoked before delivery: the order is closed for good, and the app is told it may finish the transaction.
  const before = transaction(early, { productId: product, revocationDate: Date.now(), revocationReason: 1 });
  assert.equal(await notified(s, s.notice('REVOKE', before)), 'accepted');
  assert.deepEqual([(await s.order(early)).status, !!(await s.row(early)).revoked_at, (await s.row(early)).review, await s.balance(b)], ['cancelled', true, null, 0]);
  assert.deepEqual(await s.service.submit(b, early, { receipt: s.receipt(early, { productId: product, transactionId: before.transactionId }) }), { status: 'refunded', kind: 'points' });
  assert.equal(await s.balance(b), 0, 'a refunded order is never delivered');
  assert.equal((await s.unit.transaction(sc => s.service.read(sc, b.id, early))).status, 'refunded');
  // A receipt that already says it was revoked is not a purchase.
  const { apple_order: third } = await s.create(b, 'pack6');
  assert.deepEqual(await s.service.submit(b, third, { receipt: s.receipt(third, { productId: product, revocationDate: Date.now(), revocationReason: 0 }) }), { status: 'refunded', kind: 'points' });
  assert.equal(await s.balance(b), 0);
  assert.deepEqual((await s.notifications()).map(n => n.outcome), ['review', 'revoked'], 'a refund of a delivered order is held for a person; one before delivery only closes it');
});
test('the notification endpoint verifies the shape of the request, answers success only once committed, and answers 503 without a channel', async t => {
  const { s, a, product } = await ready(t, 'apple_http');
  const serve = handler => new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve(server)); });
  const live = await serve(appleNotify(s.service)), idle = await serve(appleNotify(undefined));
  t.after(() => { live.close(); idle.close(); live.closeAllConnections(); idle.closeAllConnections(); });
  const post = (server, body, { type = 'application/json', method = 'POST', headers = {} } = {}) => fetch(`http://127.0.0.1:${server.address().port}/`, { method, headers: { 'Content-Type': type, ...headers }, body: method === 'POST' ? body : undefined }).then(r => r.status);
  const { apple_order: id } = await s.create(a, 'pack6'), tx = transaction(id, { productId: product });
  assert.equal(await post(live, '', { method: 'GET' }), 405);
  assert.equal(await post(live, '{}', { type: 'text/plain' }), 415);
  assert.equal(await post(live, '{', {}), 400);
  assert.equal(await post(live, JSON.stringify({ signedPayload: 1 })), 400);
  assert.equal(await post(live, JSON.stringify({ signedPayload: 'a.b.c' })), 401);
  assert.equal(await post(live, JSON.stringify({ signedPayload: 'x'.repeat(200 * 1024) })), 413);
  assert.equal(await s.balance(a), 0);
  assert.equal(await post(live, JSON.stringify({ signedPayload: s.notice('ONE_TIME_CHARGE', tx) })), 200);
  assert.equal(await s.balance(a), 8 * P);
  assert.equal(await post(idle, JSON.stringify({ signedPayload: s.notice('TEST', undefined) })), 503, 'Apple retries a 503');
});
