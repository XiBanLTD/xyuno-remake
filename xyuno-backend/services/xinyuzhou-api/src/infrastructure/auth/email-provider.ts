import type { EmailPolicy, EmailMailer, EmailProvisioner } from '../../business/ports/email.js';
interface ProviderConfig extends EmailPolicy {
    accessKeyFile?: string;
    managementTokenFile?: string;
    management?: string;
    sender?: string;
}
import { createHmac, randomUUID } from 'node:crypto';
import { privateText } from './email-config.js';
import { BusinessError } from '../../business/rules.js';
const unavailable = () => new BusinessError('unavailable', 'email_unavailable', '验证邮件暂时无法发送，请稍后重试。', { retry_after: 60 });
const percent = (value: unknown) => encodeURIComponent(String(value)).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
export function aliyunMailer(config: ProviderConfig, request: typeof fetch = fetch): EmailMailer {
    const source = privateText(config.accessKeyFile);
    const field = (name: string) => new RegExp('AccessKey\\s*' + name + '\\s*[:：=]?\\s*([A-Za-z0-9]+)', 'i').exec(source)?.[1];
    const access = field('ID'), secret = field('Secret');
    if (!/^LTAI[A-Za-z0-9]+$/.test(access || '') || !secret || secret.length < 20)
        throw new Error('Invalid email AccessKey file');
    return async ({ email, code }) => {
        const params: Record<string, unknown> = { Action: 'SingleSendMail', Version: '2015-11-23', Format: 'JSON', RegionId: 'cn-hangzhou',
            AccessKeyId: access, SignatureMethod: 'HMAC-SHA1', SignatureVersion: '1.0', SignatureNonce: randomUUID(),
            Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), AccountName: config.sender, AddressType: 1,
            ReplyToAddress: false, ToAddress: email, Subject: '芯宇宙注册验证码', FromAlias: '芯宇宙', ClickTrace: '0',
            TextBody: `你的芯宇宙注册验证码是：${code}\n\n验证码 5 分钟内有效，只能使用一次。请勿向任何人透露。\n如果不是你本人操作，请忽略此邮件。\n\n芯宇宙` };
        const canonical = Object.keys(params).sort().map(k => percent(k) + '=' + percent(params[k])).join('&');
        const signature = createHmac('sha1', secret + '&').update('POST&%2F&' + percent(canonical)).digest('base64');
        try {
            const response = await request('https://dm.aliyuncs.com/', { method: 'POST', redirect: 'error',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: canonical + '&Signature=' + percent(signature),
                signal: AbortSignal.timeout(12000) });
            const result = await response.json();
            if (!response.ok || result.Code || !result.RequestId)
                throw unavailable();
            return { requestId: result.RequestId }; // Accepted, not proof of delivery.
        }
        catch {
            throw unavailable();
        } // Never log/reflect signed bodies, secrets or codes. No automatic retry.
    };
}
export function platformProvisioner(config: ProviderConfig, request: typeof fetch = fetch): EmailProvisioner {
    const token = privateText(config.managementTokenFile).split(/\r?\n/)[0];
    if (token.length < 32 || token.length > 256)
        throw new Error('Invalid email registration management token');
    return async (subject) => {
        try {
            const response = await request(config.management + '/api/internal/web-registration', { method: 'POST', redirect: 'error',
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ subject }),
                signal: AbortSignal.timeout(12000) });
            const result = await response.json();
            if (!response.ok || result.app_id !== config.appId || !/^sk-[a-f0-9]+\.[a-f0-9]+$/.test(result.issued_sk || '') ||
                ![result.device_id, result.tenant_id, result.key_id].every(v => typeof v === 'string' && v.length > 0))
                throw new Error('Invalid allocation');
            return result;
        }
        catch {
            throw new BusinessError('unavailable', 'registration_pending', '账号分配暂未完成，请用相同资料重试，不会重复分配 SK。');
        }
    };
}
