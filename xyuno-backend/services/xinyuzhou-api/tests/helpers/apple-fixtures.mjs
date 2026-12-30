import { createHash, generateKeyPairSync, randomUUID, sign, X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * Offline Apple fixtures. The certificate chain is generated here for each test run (nothing is read from disk or from
 * Apple): a minimal X.509 encoder signs root, intermediate and leaf with freshly generated P-256 keys, and carries the two
 * Apple policy extensions that the verifier looks for.
 */
export const LEAF_OID = '1.2.840.113635.100.6.11.1';
export const INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';
const length = n => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const der = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), length(body.length), body]); };
const seq = (...parts) => der(0x30, ...parts);
const set = (...parts) => der(0x31, ...parts);
function oid(text) {
  const [a, b, ...rest] = text.split('.').map(Number), out = [40 * a + b];
  for (const arc of rest) { const chunk = [arc & 0x7f]; for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f)); out.push(...chunk); }
  return der(0x06, Buffer.from(out));
}
const name = common => seq(set(seq(oid('2.5.4.3'), der(0x0c, Buffer.from(common)))));
const pad = n => String(n).padStart(2, '0');
const time = date => der(0x17, Buffer.from(`${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`));
const extension = (id, value, critical = false) => seq(oid(id), ...(critical ? [der(0x01, Buffer.from([0xff]))] : []), der(0x04, value));
function certificate({ subject, issuer, key, issuerKey, from, to, ca, policy }) {
  const extensions = [extension('2.5.29.19', seq(...(ca ? [der(0x01, Buffer.from([0xff]))] : [])), true)];
  if (policy) extensions.push(extension(policy, der(0x05, Buffer.alloc(0))));
  const algorithm = seq(oid('1.2.840.10045.4.3.2'));
  const tbs = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.from([1, ...randomUUID().replaceAll('-', '').slice(0, 14).match(/../g).map(h => parseInt(h, 16) & 0x7f)])),
    algorithm, name(issuer), seq(time(from), time(to)), name(subject), key.publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, seq(...extensions)));
  const signature = sign('sha256', tbs, issuerKey.privateKey);
  return seq(tbs, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
}
const pair = (curve = 'prime256v1') => generateKeyPairSync('ec', { namedCurve: curve });
const day = 86400_000;
/**
 * A three-level chain. Options bend one property each so a test can show that the verifier notices it:
 * `leafPolicy`/`intermediatePolicy` (set `null` to omit), `leafCurve`, `leafFrom`/`leafTo`.
 */
export function appleChain({ now = new Date(), leafPolicy = LEAF_OID, intermediatePolicy = INTERMEDIATE_OID, leafCurve = 'prime256v1', leafFrom, leafTo } = {}) {
  const rootKey = pair(), intermediateKey = pair(), leafKey = pair(leafCurve);
  const from = new Date(+now - 30 * day), to = new Date(+now + 365 * day);
  const root = certificate({ subject: 'Fixture Root', issuer: 'Fixture Root', key: rootKey, issuerKey: rootKey, from, to, ca: true });
  const intermediate = certificate({ subject: 'Fixture Intermediate', issuer: 'Fixture Root', key: intermediateKey, issuerKey: rootKey, from, to, ca: true, policy: intermediatePolicy ?? undefined });
  const leaf = certificate({ subject: 'Fixture Leaf', issuer: 'Fixture Intermediate', key: leafKey, issuerKey: intermediateKey, from: leafFrom ?? from, to: leafTo ?? to, ca: false, policy: leafPolicy ?? undefined });
  const x5c = [leaf, intermediate, root].map(d => d.toString('base64'));
  const rootPem = new X509Certificate(root).toString();
  const rootFingerprint = createHash('sha256').update(root).digest('hex');
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  /** A compact JWS signed by the leaf key; `header` overrides header fields (including `x5c`). */
  function jws(payload, header = {}, { key = leafKey } = {}) {
    const head = encode({ alg: 'ES256', x5c, ...header }), body = encode(payload);
    return `${head}.${body}.${sign('sha256', Buffer.from(`${head}.${body}`), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  }
  return { rootPem, rootFingerprint, x5c, jws, leafKey, intermediateKey, rootKey };
}
/** A temporary directory with the root certificate and a private key file, for the configuration loader. */
export function appleFiles(chain) {
  const directory = mkdtempSync(join(tmpdir(), 'xyuno-apple-'));
  const root = join(directory, 'root.pem'), key = join(directory, 'key.p8');
  writeFileSync(root, chain.rootPem, { mode: 0o600 });
  writeFileSync(key, pair().privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return { directory, root, key, remove: () => rmSync(directory, { recursive: true, force: true }) };
}
export const APPLE_BUNDLE = 'com.example.player';
export const orderHex = () => randomUUID().replaceAll('-', '');
/** The decoded payload of a StoreKit signed transaction for an order. */
export function transaction(orderId, overrides = {}) {
  const hex = orderId.slice('order_'.length);
  return {
    transactionId: String(2_000_000_000 + Math.floor(Math.random() * 1_000_000_000)), originalTransactionId: '1000000001', bundleId: APPLE_BUNDLE,
    productId: 'com.example.points.6', type: 'Consumable', environment: 'Sandbox', storefront: 'CHN', currency: 'CNY', price: 6000,
    purchaseDate: Date.now(), appAccountToken: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`, ...overrides,
  };
}
