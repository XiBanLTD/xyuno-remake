import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { LegacyModerationCredentials, LegacyModerationIssuer } from '../../business/moderation/legacy-token.js';
export const legacyModerationPolicy = JSON.stringify({ Version: '1', Statement: [{ Effect: 'Allow', Action: 'yundun-greenweb:TextModerationPlus', Resource: '*' }] });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export class AliyunLegacyModerationIssuer implements LegacyModerationIssuer {
    constructor(private env: NodeJS.ProcessEnv = process.env, private request: typeof fetch = fetch, private load: typeof readFile = readFile) { }
    configured() { return Boolean(this.env.WEBAPP2_MODERATION_ROLE_ARN && this.env.WEBAPP2_MODERATION_SIGNER_FILE); }
    async issue(scope: string): Promise<LegacyModerationCredentials> {
        if (!this.configured())
            throw Error('moderation_not_configured');
        const signer = JSON.parse(await this.load(this.env.WEBAPP2_MODERATION_SIGNER_FILE!, 'utf8'));
        if (!signer.AccessKeyId || !signer.AccessKeySecret)
            throw Error('moderation_not_configured');
        const body = new URLSearchParams({ RoleArn: this.env.WEBAPP2_MODERATION_ROLE_ARN!, RoleSessionName: 'xyuno-' + hash(scope).slice(0, 24), DurationSeconds: '900', Policy: legacyModerationPolicy }).toString();
        const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', host: 'sts.cn-beijing.aliyuncs.com', 'x-acs-action': 'AssumeRole', 'x-acs-content-sha256': hash(body), 'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), 'x-acs-signature-nonce': randomUUID(), 'x-acs-version': '2015-04-01' };
        if (signer.SecurityToken)
            headers['x-acs-security-token'] = signer.SecurityToken;
        const names = Object.keys(headers).sort(), signed = names.join(';');
        const canonical = names.map(name => name + ':' + headers[name] + '\n').join('');
        const canonicalRequest = ['POST', '/', '', canonical, signed, hash(body)].join('\n');
        const signature = createHmac('sha256', signer.AccessKeySecret).update('ACS3-HMAC-SHA256\n' + hash(canonicalRequest)).digest('hex');
        headers.authorization = 'ACS3-HMAC-SHA256 Credential=' + signer.AccessKeyId + ',SignedHeaders=' + signed + ',Signature=' + signature;
        delete headers.host;
        const response = await this.request('https://sts.cn-beijing.aliyuncs.com/', { method: 'POST', headers, body, redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(12000) });
        const { Credentials: c } = await response.json() as {
            Credentials?: LegacyModerationCredentials;
        };
        if (!response.ok || !c || !['AccessKeyId', 'AccessKeySecret', 'SecurityToken', 'Expiration'].every(k => typeof c[k as keyof typeof c] === 'string' && c[k as keyof typeof c]) || !(Date.parse(c.Expiration) > Date.now() + 120000))
            throw Error('moderation_token_unavailable');
        return { AccessKeyId: c.AccessKeyId, AccessKeySecret: c.AccessKeySecret, SecurityToken: c.SecurityToken, Expiration: c.Expiration };
    }
}
