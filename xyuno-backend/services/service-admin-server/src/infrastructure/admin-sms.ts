import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { AdminSms, SmsDelivery } from '../ports/admin-sms.js';

const host = 'dysmsapi.aliyuncs.com';
const algorithm = 'ACS3-HMAC-SHA256';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g,
  char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
type Transport = (url: string, options: RequestInit) => Promise<Response>;

export function configuredAdminSms(
  env: NodeJS.ProcessEnv,
  transport: Transport = fetch,
): AdminSms | undefined {
  if (env.ADMIN_SMS_ENABLED !== 'true') return undefined;
  const keyId = env.ADMIN_SMS_ALIYUN_ACCESS_KEY_ID;
  const secret = env.ADMIN_SMS_ALIYUN_ACCESS_KEY_SECRET;
  const sign = env.ADMIN_SMS_ALIYUN_SIGN_NAME;
  const template = env.ADMIN_SMS_ALIYUN_TEMPLATE_CODE;
  const hex = env.ADMIN_SMS_HMAC_KEY_HEX;
  const budget = Number(env.ADMIN_SMS_HOURLY_BUDGET);
  if (!keyId?.trim() || !secret?.trim() || !sign?.trim() || !template?.trim() ||
      !hex || !/^[0-9a-f]{64}$/i.test(hex) || !Number.isSafeInteger(budget) || budget <= 0)
    return undefined;

  const key = Buffer.from(hex, 'hex');
  const hash = (value: string) => createHmac('sha256', key).update(value).digest('hex');
  return {
    budget,
    phoneHash: phone => hash('phone\0' + phone),
    codeHash: (id, code) => hash('code\0' + id + '\0' + code),
    async send(phone, code, challengeId): Promise<SmsDelivery> {
      // SendSms expects domestic numbers without the country calling code.
      const query = Object.entries({
        OutId: challengeId, PhoneNumbers: phone.slice(3), SignName: sign,
        TemplateCode: template, TemplateParam: JSON.stringify({ code }),
      }).map(([k, v]) => k + '=' + encode(v)).join('&');
      const headers: Record<string, string> = {
        host, 'x-acs-action': 'SendSms', 'x-acs-content-sha256': sha256(''),
        'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        'x-acs-signature-nonce': randomUUID(), 'x-acs-version': '2017-05-25',
      };
      const names = Object.keys(headers).sort();
      const signed = names.join(';');
      const canonical = ['POST', '/', query, names.map(n => n + ':' + headers[n] + '\n').join(''),
        signed, headers['x-acs-content-sha256']].join('\n');
      const signature = createHmac('sha256', secret).update(algorithm + '\n' + sha256(canonical)).digest('hex');
      headers.authorization = algorithm + ' Credential=' + keyId + ',SignedHeaders=' + signed + ',Signature=' + signature;
      try {
        const response = await transport('https://' + host + '/?' + query, {
          method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        if (response.status >= 500) return 'unknown';
        const result = await response.json() as { Code?: string };
        if (response.ok && result.Code === 'OK') return 'sent';
        return result.Code && result.Code !== 'OK' ? 'rejected' : 'unknown';
      } catch {
        // The provider might have accepted the SMS before a network or parse error.
        return 'unknown';
      }
    },
  };
}
