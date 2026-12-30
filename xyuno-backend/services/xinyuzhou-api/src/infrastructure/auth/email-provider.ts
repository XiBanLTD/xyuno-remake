import type { EmailPolicy, EmailMailer, EmailProvisioner, EmailKeyRotator, VerifyLoginDevice } from '../../business/ports/email.js';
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
    return async ({ email, code, purpose }) => {
        const reset = purpose === 'reset';
        const params: Record<string, unknown> = { Action: 'SingleSendMail', Version: '2015-11-23', Format: 'JSON', RegionId: 'cn-hangzhou',
            AccessKeyId: access, SignatureMethod: 'HMAC-SHA1', SignatureVersion: '1.0', SignatureNonce: randomUUID(),
            Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), AccountName: config.sender, AddressType: 1,
            ReplyToAddress: false, ToAddress: email, Subject: reset ? '芯宇宙找回密码验证码' : '芯宇宙注册验证码', FromAlias: '芯宇宙', ClickTrace: '0',
            TextBody: `你的芯宇宙${reset ? '找回密码' : '注册'}验证码是：${code}\n\n验证码 5 分钟内有效，只能使用一次。请勿向任何人透露。\n如果不是你本人操作，请忽略此邮件。\n\n芯宇宙` };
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
function managementToken(config: ProviderConfig) {
    const token = privateText(config.managementTokenFile).split(/\r?\n/)[0];
    if (token.length < 32 || token.length > 256) throw new Error('Invalid email registration management token');
    return token;
}
export function platformProvisioner(config: ProviderConfig, request: typeof fetch = fetch): EmailProvisioner {
    const token = managementToken(config);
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


export function platformKeyRotator(config: ProviderConfig, request: typeof fetch = fetch): EmailKeyRotator {
    const token = managementToken(config);
    return async input => {
        let response: Response;
        try {
            response = await request(config.management + '/api/internal/web-registration/rotate', {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify(input)
            });
            if (response.ok) {
                const result = await response.json();
                if (result && ['app_id','tenant_id','device_id','key_id','issued_sk'].every(k => typeof result[k] === 'string' && result[k])) return result;
            }
            await response.body?.cancel();
        } catch {
            throw new BusinessError('unavailable', 'sk_rotation_pending', '暂时无法确认密钥更新，请使用原操作编号重试或重新登录。');
        }
        if ([403,404,409].includes(response.status))
            throw new BusinessError('conflict', 'sk_rotation_binding_unavailable', '当前设备绑定无法更新，请联系管理员核实。');
        throw new BusinessError('unavailable', 'sk_rotation_pending', '暂时无法确认密钥更新，请使用原操作编号重试或重新登录。');
    };
}


export function platformLoginVerifier(config: ProviderConfig, request: typeof fetch = fetch): VerifyLoginDevice {
    const token = managementToken(config);
    const unavailable = () => new BusinessError('unavailable', 'authorization_unavailable', '暂时无法验证设备授权，请稍后重试。');
    return async binding => {
        let response: Response, result;
        try {
            response = await request(config.management + '/api/internal/resolve', {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify({ key_id: binding.key_id })
            });
            result = await response.json();
        } catch { throw unavailable(); }
        // Legacy resolve uses the same status for service credential and device
        // failures. Only its explicit device errors identify a revoked grant.
        if (response.status === 401 && result?.error?.message === '设备 SK 无效、过期或已撤销。')
            throw new BusinessError('unauthorized', 'authorization_failed', '设备密钥已失效，请联系管理员。');
        if (response.status === 403 && ['代理商权益已到期或被停用。','设备或应用已停用，或设备权益已到期。'].includes(result?.error?.message))
            throw new BusinessError('forbidden', 'device_disabled', '设备或服务权益已停用或到期。');
        if (!response.ok || result?.role !== 'device' || !result.key_id || !result.tenant || !result.device_id) throw unavailable();
        if (result.key_id !== binding.key_id || result.tenant !== binding.tenant_id ||
            result.device_id !== binding.device_id || result.user !== binding.device_id)
            throw new BusinessError('conflict', 'sk_binding_changed', '登录设备的归属已变化，请联系管理员。');
    };
}
