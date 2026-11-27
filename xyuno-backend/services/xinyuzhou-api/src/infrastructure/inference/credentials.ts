import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes, createCipheriv, createDecipheriv, } from 'node:crypto';
export function serviceCredential(file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
        writeFileSync(file, randomBytes(32).toString('hex') + '\n', {
            mode: 0o600,
            flag: 'wx',
        });
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST')
            throw e;
    }
    if (statSync(file).mode & 0o077)
        throw new Error('Service credential must be private');
    const token = readFileSync(file, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(token))
        throw new Error('Invalid service credential');
    return {token,...credentialFromToken(token)};
}
/** Derive the same envelope cipher from an already validated existing service token. */
export function credentialFromToken(token:string) {
    const key = createHash('sha256').update(token).digest();
    return {
        seal(value: string) {
            return encrypt(value, key, randomBytes(12));
        },
        open(value: string | null) {
            // Preserve the legacy native TypeError for a null database credential; no fallback or new validation.
            const bytes = Buffer.from(value!, 'base64');
            const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
            d.setAuthTag(bytes.subarray(12, 28));
            return Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString('utf8');
        },
    };
}
function encrypt(value: string, key: Buffer, nonce: Buffer) {
    const c = createCipheriv('aes-256-gcm', key, nonce);
    const bytes = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return Buffer.concat([nonce, c.getAuthTag(), bytes]).toString('base64');
}
