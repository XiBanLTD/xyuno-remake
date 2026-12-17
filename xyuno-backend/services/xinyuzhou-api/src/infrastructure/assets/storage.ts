import { localAssetStorage } from './local-storage.js';
import { existsSync, readFileSync } from 'node:fs';
import OSS from 'ali-oss';
import { MAX_ASSET_READ_BYTES } from '../../business/assets/normalization.js';
// Preserve the original credential-file lookup base without executing the old module.
const legacyModuleUrl = new URL('../../../backend/assets/', import.meta.url);
// Credentials are loaded only by the backend. No shell evaluation or raw error logging.
export function assetStorageFromConfig({ allowLegacyFiles = true } = {}) {
    if (process.env.XINYUZHOU_LOCAL_ASSETS_DIRECTORY) {
        const database = new URL(process.env.WEBAPP2_DATABASE_URL || process.env.CLIENT_DATABASE_URL || '');
        if (database.hostname !== 'localhost' || !database.searchParams.get('host')?.startsWith('/private/tmp/xyuno-admin-pg-'))
            throw Error('Local assets require the isolated local development PostgreSQL socket');
        return localAssetStorage({directory:process.env.XINYUZHOU_LOCAL_ASSETS_DIRECTORY,
            origin:process.env.XINYUZHOU_LOCAL_ASSETS_ORIGIN!,
            secret:readFileSync(process.env.XINYUZHOU_LOCAL_ASSETS_SECRET_FILE!, 'utf8').trim()});
    }
    const values: Record<string, string | undefined> = {};
    const file = process.env.WEBAPP2_OSS_ENV_FILE ||
        new URL('../../../../.runtime/credentials/osskey', legacyModuleUrl);
    if ((allowLegacyFiles || process.env.WEBAPP2_OSS_ENV_FILE) && existsSync(file)) {
        for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || line.startsWith('#'))
                continue;
            const label = line.match(/^AccessKey\s+(ID|Secret)\s+(\S+)$/i);
            if (label) {
                values[label[1].toLowerCase() === 'id'
                    ? 'OSS_ACCESS_KEY_ID'
                    : 'OSS_ACCESS_KEY_SECRET'] = label[2];
                continue;
            }
            const env = line.match(/^(OSS_[A-Z_]+)=(.*)$/);
            if (env)
                values[env[1]] = env[2].trim().replace(/^(['"])(.*)\1$/, '$2');
        }
    }
    if (allowLegacyFiles && !values.OSS_ACCESS_KEY_ID && !process.env.OSS_ACCESS_KEY_ID) {
        const keys = process.env.WEBAPP2_OSS_KEYS_FILE ||
            new URL('../../../../.runtime/credentials/keys', legacyModuleUrl);
        if (existsSync(keys)) {
            const lines = readFileSync(keys, 'utf8')
                .split(/\r?\n/)
                .map((x) => x.trim())
                .filter(Boolean);
            const start = lines.indexOf('阿里云ossram');
            if (start >= 0) {
                const entries = [];
                for (const line of lines.slice(start + 1)) {
                    if (!/^[A-Za-z0-9+/_=.-]{16,}$/.test(line))
                        break;
                    entries.push(line);
                }
                if (entries.length === 2 || entries.length === 3)
                    [values.OSS_ACCESS_KEY_ID, values.OSS_ACCESS_KEY_SECRET] =
                        entries.slice(-2);
            }
        }
    }
    for (const name of [
        'OSS_ACCESS_KEY_ID',
        'OSS_ACCESS_KEY_SECRET',
        'OSS_SECURITY_TOKEN',
        'OSS_BUCKET',
        'OSS_ENDPOINT',
    ])
        if (process.env[name])
            values[name] = process.env[name];
    if (!values.OSS_ACCESS_KEY_ID && !values.OSS_ACCESS_KEY_SECRET)
        return null;
    if (!values.OSS_ACCESS_KEY_ID || !values.OSS_ACCESS_KEY_SECRET)
        throw new Error('Incomplete OSS credentials');
    const endpoint = values.OSS_ENDPOINT || 'https://oss-cn-beijing.aliyuncs.com';
    const url = new URL(endpoint.includes('://') ? endpoint : 'https://' + endpoint);
    if (url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash)
        throw new Error('Invalid OSS endpoint');
    const bucket = values.OSS_BUCKET || 'xinbanapp-download';
    const client = new OSS({
        accessKeyId: values.OSS_ACCESS_KEY_ID,
        accessKeySecret: values.OSS_ACCESS_KEY_SECRET,
        stsToken: values.OSS_SECURITY_TOKEN,
        bucket,
        endpoint: url.origin,
        secure: true,
        timeout: 15000,
    });
    const check = (key: string) => {
        if (!/^webapp2-assets\/asset_[a-f0-9-]{36}\.(?:webp|wav)$/.test(key))
            throw new Error('Invalid asset object key');
    };
    return {
        legacyHost: `${bucket}.${url.hostname}`,
        async put(key: string, data: Buffer) {
            check(key);
            await client.put(key, data, {
                headers: {
                    'x-oss-object-acl': 'private',
                    'Content-Type': key.endsWith('.wav')?'audio/wav':'image/webp',
                    'Cache-Control': 'private, max-age=300',
                },
            });
        },
        sign(key: string) {
            check(key);
            return client.signatureUrl(key, { expires: 300, method: 'GET' });
        },
        async read(key: string) {
            check(key);
            const { stream, res } = await client.getStream(key);
            const timer = setTimeout(() => stream.destroy(new Error('Asset read timeout')), 15000);
            try {
                if (Number(res?.headers?.['content-length']) > MAX_ASSET_READ_BYTES)
                    throw new Error('Asset read limit');
                const chunks: Buffer[] = [];
                let size = 0;
                for await (const supplied of stream) {
                    const chunk: Buffer = supplied;
                    size += chunk.length;
                    if (size > MAX_ASSET_READ_BYTES)
                        throw new Error('Asset read limit');
                    chunks.push(chunk);
                }
                return Buffer.concat(chunks, size);
            }
            finally {
                clearTimeout(timer);
                stream.destroy();
            }
        },
        async delete(key: string) {
            check(key);
            await client.delete(key);
        },
    };
}
