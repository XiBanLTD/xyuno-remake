import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { verifyJws, AppleSignatureInvalid, MAX_JWS_LENGTH } from '../../src/infrastructure/apple/jws.js';
import { loadApple } from '../../src/infrastructure/apple/config.js';
import { classify, SANDBOX_UNLISTED } from '../../src/business/apple/classify.js';
import { orderToken, orderFromToken } from '../../src/business/apple/token.js';
import { appleChain, appleFiles, transaction, orderHex, APPLE_BUNDLE, LEAF_OID } from '../helpers/apple-fixtures.mjs';
// Batch 7 (E3): offline verification of Apple signed payloads against a certificate chain generated for this run.
const invalid = (compact, options) => assert.throws(() => verifyJws(compact, options), AppleSignatureInvalid);
test('a signed payload verifies against its pinned root, with no network', () => {
  const chain = appleChain(), payload = { transactionId: '1', productId: 'p' };
  assert.deepEqual(verifyJws(chain.jws(payload), { rootFingerprint: chain.rootFingerprint }), payload);
  assert.equal(verifyJws(chain.jws(payload), { rootFingerprint: chain.rootFingerprint, at: new Date(Date.now() + 100 * 86400_000) }).productId, 'p');
});
test('every way the chain, the policy or the signature can be wrong is refused with a static message', () => {
  const chain = appleChain(), other = appleChain(), good = chain.jws({ transactionId: '1', secret: 'visible-only-if-leaked' });
  const options = { rootFingerprint: chain.rootFingerprint };
  const [head, body, signature] = good.split('.');
  const edited = Buffer.from(JSON.stringify({ transactionId: '2', secret: 'visible-only-if-leaked' })).toString('base64url');
  const cases = {
    'edited payload': [`${head}.${edited}.${signature}`, options],
    'edited signature': [`${head}.${body}.${signature.slice(0, -2)}AA`, options],
    'wrong pinned root': [good, { rootFingerprint: other.rootFingerprint }],
    'a chain whose root is not the pinned one': [other.jws({ transactionId: '1' }), options],
    'an unpinned fingerprint': [good, { rootFingerprint: 'zz' }],
    'a leaf signed by a key that is not in the chain': [chain.jws({ a: 1 }, {}, { key: other.leafKey }), options],
    'another algorithm': [chain.jws({ a: 1 }, { alg: 'HS256' }), options],
    'two certificates': [chain.jws({ a: 1 }, { x5c: chain.x5c.slice(0, 2) }), options],
    'a certificate that is not base64': [chain.jws({ a: 1 }, { x5c: [chain.x5c[0], '!!', chain.x5c[2]] }), options],
    'a leaf swapped for the root': [chain.jws({ a: 1 }, { x5c: [chain.x5c[2], chain.x5c[1], chain.x5c[2]] }), options],
    'two segments': [`${head}.${body}`, options],
    'an empty segment': [`${head}..${signature}`, options],
    'not a string': [42, options],
    'beyond the size limit': ['a'.repeat(MAX_JWS_LENGTH + 1), options],
  };
  const bent = [
    ['a leaf outside its validity', { leafTo: new Date(Date.now() - 86400_000) }, 'certificate validity'], ['a leaf without the Apple policy', { leafPolicy: null }, 'certificate policy'],
    ['an intermediate without the Apple policy', { intermediatePolicy: null }, 'certificate policy'], ['a leaf with another curve', { leafCurve: 'secp384r1' }, 'leaf key'],
  ];
  for (const [name, bend, reason] of bent) { const c = appleChain(bend); assert.throws(() => verifyJws(c.jws({ a: 1 }), { rootFingerprint: c.rootFingerprint }), error => error instanceof AppleSignatureInvalid && error.reason === reason, name); }
  const reasons = Object.fromEntries(Object.entries(cases).map(([name, [compact, option]]) => { try { verifyJws(compact, option); } catch (error) { return [name, error.reason]; } return [name, 'accepted']; }));
  assert.deepEqual(reasons, {
    'edited payload': 'signature', 'edited signature': 'signature', 'wrong pinned root': 'root fingerprint', 'a chain whose root is not the pinned one': 'root fingerprint',
    'an unpinned fingerprint': 'root fingerprint', 'a leaf signed by a key that is not in the chain': 'signature', 'another algorithm': 'algorithm', 'two certificates': 'certificate chain length',
    'a certificate that is not base64': 'certificate encoding', 'a leaf swapped for the root': 'certificate chain', 'two segments': 'format', 'an empty segment': 'format', 'not a string': 'format', 'beyond the size limit': 'format',
  });
  for (const [name, [compact, option]] of Object.entries(cases)) {
    assert.throws(() => verifyJws(compact, option), error => error instanceof AppleSignatureInvalid && !error.message.includes('visible-only-if-leaked'), name);
  }
  invalid(good, { rootFingerprint: chain.rootFingerprint, at: new Date(Date.now() + 5000 * 86400_000) });
  invalid(good, { rootFingerprint: chain.rootFingerprint, at: new Date('invalid') });
});
test('a leaf that is not yet valid, and one signed by an intermediate the chain does not name, are refused', () => {
  const early = appleChain({ leafFrom: new Date(Date.now() + 86400_000) });
  invalid(early.jws({ a: 1 }), { rootFingerprint: early.rootFingerprint });
  const chain = appleChain(), other = appleChain();
  // The leaf of one chain under the intermediate and root of another.
  invalid(chain.jws({ a: 1 }, { x5c: [chain.x5c[0], other.x5c[1], other.x5c[2]] }), { rootFingerprint: other.rootFingerprint });
  assert.ok(LEAF_OID);
});
test('the order number and the StoreKit account token are the same value in two shapes', () => {
  const hex = orderHex(), id = 'order_' + hex, token = orderToken(id);
  assert.match(token, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(orderFromToken(token), id);
  assert.equal(orderFromToken(token.toUpperCase()), id);
  for (const bad of [undefined, 3, 'order_xyz', 'order_' + hex.slice(1), randomUUID() + 'x']) { assert.equal(orderToken(bad), undefined); }
  assert.equal(orderFromToken('nope'), undefined);
});
const config = (extra = {}) => ({ bundleId: APPLE_BUNDLE, environment: 'Sandbox', reviewAccounts: [], ...extra });
const order = (kind = 'credits', extra = {}) => { const id = 'order_' + orderHex(); return { id, account_id: 'acc_' + randomUUID(), snapshot: { kind, config: { apple_product_id: 'com.example.points.6' } }, ...extra }; };
test('classification follows the first mismatch in a fixed order', () => {
  const o = order(), tx = transaction(o.id);
  assert.deepEqual(classify(tx, o, config(), o.account_id), { ok: true });
  assert.deepEqual(classify(tx, o, config()), { ok: true }, 'a notification carries no player');
  assert.deepEqual(classify(tx, o, config(), 'acc_' + randomUUID()), { reject: { http: 404, code: 'not_found' } });
  assert.deepEqual(classify({ ...tx, bundleId: 'com.other' }, o, config()), { reject: { http: 409, code: 'apple_bundle_mismatch' } });
  assert.deepEqual(classify({ ...tx, environment: 'Production' }, o, config()), { reject: { http: 409, code: 'apple_environment_mismatch' } });
  assert.deepEqual(classify({ ...tx, appAccountToken: randomUUID() }, o, config()), { reject: { http: 404, code: 'not_found' } });
  assert.deepEqual(classify({ ...tx, appAccountToken: undefined }, o, config()), { reject: { http: 404, code: 'not_found' } });
  assert.deepEqual(classify({ ...tx, type: 'Auto-Renewable Subscription' }, o, config()), { review: 'apple_type_mismatch' });
  assert.deepEqual(classify({ ...tx, productId: 'com.example.other' }, o, config()), { review: 'apple_product_mismatch' });
  const month = order('membership');
  assert.deepEqual(classify(transaction(month.id, { type: 'Non-Renewing Subscription' }), month, config()), { ok: true });
  assert.deepEqual(classify(transaction(month.id), month, config()), { review: 'apple_type_mismatch' }, 'a consumable is not a month card');
});
test('a Production server delivers a Sandbox purchase only for a listed review account', () => {
  const o = order(), tx = transaction(o.id, { environment: 'Sandbox' }), production = config({ environment: 'Production' });
  assert.deepEqual(classify(tx, o, production), { review: SANDBOX_UNLISTED });
  assert.deepEqual(classify(tx, o, config({ environment: 'Production', reviewAccounts: [o.account_id] })), { ok: true });
  assert.deepEqual(classify(transaction(o.id, { environment: 'Production' }), o, production), { ok: true });
  // The hold applies only once the transaction is known to name this order; a stranger's Sandbox purchase is simply unknown.
  assert.deepEqual(classify({ ...tx, appAccountToken: randomUUID() }, o, production), { reject: { http: 404, code: 'not_found' } });
});
test('configuration is read once, only when processing is on, and a bad one is treated as absent', t => {
  const chain = appleChain(), files = appleFiles(chain);
  t.after(files.remove);
  const warnings = []; t.mock.method(console, 'warn', (...args) => warnings.push(args));
  const env = { APPLE_PROCESSING: '1', APPLE_BUNDLE_ID: APPLE_BUNDLE, APPLE_ENVIRONMENT: 'Sandbox', APPLE_ISSUER_ID: randomUUID(), APPLE_KEY_ID: 'ABCDE12345', APPLE_PRIVATE_KEY_FILE: files.key, APPLE_ROOT_CERT_FILE: files.root };
  assert.equal(loadApple({}), undefined);
  assert.equal(loadApple({ ...env, APPLE_PROCESSING: '0' }), undefined);
  assert.equal(warnings.length, 0, 'an off switch is not an error');
  const loaded = loadApple(env);
  assert.equal(loaded.rootFingerprint, chain.rootFingerprint);
  assert.deepEqual([loaded.environment, loaded.orderTtlSeconds, loaded.newOrders, loaded.reviewAccounts], ['Sandbox', 1800, false, []]);
  assert.ok(Object.isFrozen(loaded));
  assert.equal(loadApple({ ...env, APPLE_NEW_ORDERS: '1' }).newOrders, true);
  const account = 'acc_' + randomUUID();
  assert.deepEqual(loadApple({ ...env, APPLE_ENVIRONMENT: 'Production', APPLE_REVIEW_ACCOUNTS: ` ${account} , ${account}` }).reviewAccounts, [account]);
  assert.deepEqual(loadApple({ ...env, APPLE_REVIEW_ACCOUNTS: 'not-an-account' }).reviewAccounts, [], 'a Sandbox server does not read the list');
  for (const bad of [{ APPLE_BUNDLE_ID: 'nodots' }, { APPLE_ENVIRONMENT: 'Staging' }, { APPLE_KEY_ID: 'short' }, { APPLE_ISSUER_ID: 'x' }, { APPLE_PRIVATE_KEY_FILE: 'relative.p8' },
    { APPLE_ROOT_CERT_FILE: files.key }, { APPLE_ORDER_TTL_SECONDS: '99999' }, { APPLE_ORDER_TTL_SECONDS: '0' }, { APPLE_ENVIRONMENT: 'Production', APPLE_REVIEW_ACCOUNTS: 'acc_x' },
    { APPLE_ENVIRONMENT: 'Production', APPLE_REVIEW_ACCOUNTS: Array.from({ length: 51 }, () => 'acc_' + randomUUID()).join(',') }]) {
    assert.equal(loadApple({ ...env, ...bad }), undefined, JSON.stringify(Object.keys(bad)));
  }
  assert.ok(warnings.length >= 10);
  assert.ok(warnings.every(([name, keys]) => name === 'apple_config_invalid' && keys.every(key => /^APPLE_[A-Z_]+$/.test(key))), 'only variable names are reported');
  assert.equal(loadApple({ ...env, APPLE_ORDER_TTL_SECONDS: '60' }).orderTtlSeconds, 60);
});
