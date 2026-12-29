import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
/**
 * Merchant files are read once at start-up, from absolute paths named by an environment variable. A key is never
 * inlined in a configuration file, never logged and never part of an error message.
 */
export function readSmallFile(path: unknown): Buffer {
    if (typeof path !== 'string' || !isAbsolute(path)) throw Error('invalid_file');
    const info = statSync(path);
    if (!info.isFile() || info.size > 16384) throw Error('invalid_file');
    return readFileSync(path);
}
export function readJsonObject(path: string, allowed: readonly string[]): Record<string, unknown> {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readSmallFile(path)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_config');
    for (const key of Object.keys(value)) if (!allowed.includes(key)) throw Error('invalid_config');
    return value as Record<string, unknown>;
}
export function pattern(value: unknown, expression: RegExp): string {
    if (typeof value !== 'string' || !expression.test(value)) throw Error('invalid_config');
    return value;
}
export function notifyUrl(value: unknown): string {
    if (typeof value !== 'string' || value.length > 256) throw Error('invalid_config');
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error('invalid_config');
    return url.href;
}
export function rsaPair(privatePem: Buffer, publicPem: Buffer): { privateKey: KeyObject; publicKey: KeyObject } {
    if (!publicPem.toString().startsWith('-----BEGIN PUBLIC KEY-----')) throw Error('invalid_pem');
    const privateKey = createPrivateKey(privatePem), publicKey = createPublicKey(publicPem);
    const rsa2048 = (key: KeyObject) => key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails?.modulusLength === 2048;
    // The platform's public key is the other party's; if it equals ours the files were mixed up.
    if (!rsa2048(privateKey) || !rsa2048(publicKey) || createPublicKey(privateKey).equals(publicKey)) throw Error('invalid_key');
    return { privateKey, publicKey };
}
