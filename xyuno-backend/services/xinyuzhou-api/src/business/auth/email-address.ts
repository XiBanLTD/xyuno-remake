import { createHash } from 'node:crypto';
import { requireValue } from '../rules.js';

export function emailLockKey(email: string) {
    return 'login-email:' + createHash('sha256').update(email).digest('hex');
}

export function loginEmail(value: unknown) {
    requireValue(typeof value === 'string' && value.length <= 254, 'invalid_email', '请输入有效的邮箱地址。');
    const email = value.trim().toLowerCase();
    requireValue(/^[^@\s\u0000-\u001f]{1,64}@[^@\s.]+(?:\.[^@\s.]+)+$/.test(email) && !/[\u0000-\u001f]/.test(email), 'invalid_email', '请输入有效的邮箱地址。');
    return email;
}
