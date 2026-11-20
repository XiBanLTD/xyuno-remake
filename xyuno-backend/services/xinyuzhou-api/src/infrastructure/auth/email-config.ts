import type { EmailPolicy } from '../../business/ports/email.js';
export interface EmailFileConfig extends EmailPolicy {
    management: string;
    managementTokenFile: string;
    accessKeyFile: string;
    sender: string;
}
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
export function privateText(file?: string) {
    if (!isAbsolute(file || '') || !statSync(file!).isFile() || (statSync(file!).mode & 0o077))
        throw new Error('Email authentication credential files must be absolute, private files');
    return readFileSync(file!, 'utf8').trim();
}
export function emailAuthConfig(env: NodeJS.ProcessEnv = process.env) {
    if (!env.WEBAPP2_EMAIL_AUTH_CONFIG_FILE)
        return null;
    const config = JSON.parse(privateText(env.WEBAPP2_EMAIL_AUTH_CONFIG_FILE)) as EmailFileConfig;
    if (config.trustedProxyAddresses !== undefined && (!Array.isArray(config.trustedProxyAddresses) ||
        config.trustedProxyAddresses.length > 16 || config.trustedProxyAddresses.some(ip => typeof ip !== 'string' || !isIP(ip))))
        throw new Error('Trusted authentication proxies must be explicit IP addresses');
    const origin = new URL(config.publicOrigin);
    if (origin.origin !== config.publicOrigin || (origin.protocol !== 'https:' &&
        !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))))
        throw new Error('Email authentication requires HTTPS (loopback is allowed for isolated tests)');
    const management = new URL(config.management);
    if (management.origin !== config.management || management.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(management.hostname))
        throw new Error('Email registration management must be an explicit loopback origin');
    if (!/^pa_[a-zA-Z0-9_-]+$/.test(config.appId || '') ||
        typeof config.legalVersion !== 'string' || !config.legalVersion || config.legalVersion.length > 200 ||
        !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/.test(config.sender || ''))
        throw new Error('Email registration APP, legal version and sender must be explicit');
    privateText(config.managementTokenFile);
    privateText(config.accessKeyFile);
    // Missing/invalid configuration fails startup; never fall back to a shared SK.
    return config;
}
