import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { AppleConfig, AppleEnvironment } from '../../business/apple/types.js';
export type { AppleConfig, AppleEnvironment };
const BUNDLE_ID = /^(?=.{3,155}$)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const ISSUER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Z0-9]{10}$/;
/** Account IDs are issued as `acc_` and a random UUID. */
export const ACCOUNT_ID = /^acc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_REVIEW_ACCOUNTS = 50;
function smallFile(name: unknown, maxSize = 16384): boolean {
    if (typeof name !== 'string' || !isAbsolute(name)) return false;
    try { const info = statSync(name); return info.isFile() && info.size > 0 && info.size <= maxSize; }
    catch { return false; }
}
/** Only the root certificate is read here; the private key stays on disk until the Server API client loads it. */
function rootCertificate(name: unknown): { rootFingerprint: string; rootPem: string } | undefined {
    if (!smallFile(name)) return undefined;
    try {
        const pem = readFileSync(name as string, 'utf8');
        if (!pem.startsWith('-----BEGIN CERTIFICATE-----')) return undefined;
        const cert = new X509Certificate(pem);
        return { rootFingerprint: createHash('sha256').update(cert.raw).digest('hex'), rootPem: cert.toString() };
    }
    catch { return undefined; }
}
/** An empty list for an unset value; any malformed entry, or more than 50 distinct accounts, makes the list invalid. */
function reviewAccounts(value: string | undefined): readonly string[] | undefined {
    if (value === undefined || value.trim() === '') return Object.freeze([]);
    const ids = new Set<string>();
    for (const entry of value.split(',')) {
        const id = entry.trim();
        if (!ACCOUNT_ID.test(id)) return undefined;
        ids.add(id);
    }
    return ids.size > MAX_REVIEW_ACCOUNTS ? undefined : Object.freeze([...ids]);
}
function ttl(value: string | undefined): number | undefined {
    if (value === undefined || value === '') return 1800;
    if (!/^[1-9]\d{0,4}$/.test(value)) return undefined;
    const seconds = Number(value);
    return seconds <= 86400 ? seconds : undefined;
}
/**
 * Without `APPLE_PROCESSING=1` and a complete, valid configuration there is no Apple channel: nothing is registered and no
 * request can be made. An incomplete one is reported once, by name only, and treated as absent.
 */
export function loadApple(env: Readonly<Record<string, string | undefined>>): AppleConfig | undefined {
    if (env.APPLE_PROCESSING !== '1') return undefined;
    const missing: string[] = [];
    const text = (key: string, pattern: RegExp) => { const v = env[key]; if (typeof v !== 'string' || !pattern.test(v)) missing.push(key); return v as string; };
    const bundleId = text('APPLE_BUNDLE_ID', BUNDLE_ID), issuerId = text('APPLE_ISSUER_ID', ISSUER_ID), keyId = text('APPLE_KEY_ID', KEY_ID);
    const environment = env.APPLE_ENVIRONMENT;
    if (environment !== 'Sandbox' && environment !== 'Production') missing.push('APPLE_ENVIRONMENT');
    if (!smallFile(env.APPLE_PRIVATE_KEY_FILE)) missing.push('APPLE_PRIVATE_KEY_FILE');
    const root = rootCertificate(env.APPLE_ROOT_CERT_FILE);
    if (!root) missing.push('APPLE_ROOT_CERT_FILE');
    const orderTtlSeconds = ttl(env.APPLE_ORDER_TTL_SECONDS);
    if (!orderTtlSeconds) missing.push('APPLE_ORDER_TTL_SECONDS');
    // A Sandbox server accepts only Sandbox transactions; the list is not read.
    const review = environment === 'Production' ? reviewAccounts(env.APPLE_REVIEW_ACCOUNTS) : Object.freeze([]);
    if (!review) missing.push('APPLE_REVIEW_ACCOUNTS');
    if (missing.length) { console.warn('apple_config_invalid', missing); return undefined; }
    return Object.freeze({
        bundleId, environment: environment as AppleEnvironment, issuerId, keyId, privateKeyFile: env.APPLE_PRIVATE_KEY_FILE as string,
        rootFingerprint: root!.rootFingerprint, rootPem: root!.rootPem, orderTtlSeconds: orderTtlSeconds!,
        newOrders: env.APPLE_NEW_ORDERS === '1', reviewAccounts: review!,
    });
}
