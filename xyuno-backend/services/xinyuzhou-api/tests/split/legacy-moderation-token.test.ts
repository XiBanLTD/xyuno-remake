import { test, expect } from 'bun:test';
import { LegacyModerationTokenService } from '../../src/business/moderation/legacy-token.js';
import { AliyunLegacyModerationIssuer, legacyModerationPolicy } from '../../src/infrastructure/moderation/legacy-token.js';
const c = { AccessKeyId: 'synthetic', AccessKeySecret: 'synthetic', SecurityToken: 'synthetic', Expiration: '2099-01-01T00:00:00Z' };
const a = { id: 'a', tenant_id: 't', grants: ['chat:text'] };
test('single flight, tenant isolation, thirteen minute cache', async () => {
    let now = 0, calls = 0;
    const s = new LegacyModerationTokenService({ configured: () => true, issue: async () => { calls++; return c; } }, () => now);
    await Promise.all([s.token(a), s.token(a)]);
    expect(calls).toBe(1);
    await s.token({ ...a, tenant_id: 'other' });
    expect(calls).toBe(2);
    now = 780000;
    await s.token(a);
    expect(calls).toBe(3);
});
test('authorization and five second failure cache', async () => {
    let now = 0, calls = 0;
    const s = new LegacyModerationTokenService({ configured: () => true, issue: async () => { calls++; throw Error('sensitive'); } }, () => now);
    await expect(s.token({ ...a, grants: [] })).rejects.toMatchObject({ code: 'moderation_unavailable' });
    for (let i = 0; i < 2; i++)
        await expect(s.token(a)).rejects.toMatchObject({ code: 'moderation_token_unavailable' });
    expect(calls).toBe(1);
    now = 5000;
    await expect(s.token(a)).rejects.toMatchObject({ code: 'moderation_token_unavailable' });
    expect(calls).toBe(2);
    await expect(new LegacyModerationTokenService(new AliyunLegacyModerationIssuer({})).token(a)).rejects.toMatchObject({ code: 'moderation_unavailable' });
});
test('synthetic signer issues minimum scoped 900 second grant', async () => {
    let body = '';
    const issuer = new AliyunLegacyModerationIssuer({ WEBAPP2_MODERATION_ROLE_ARN: 'synthetic-role', WEBAPP2_MODERATION_SIGNER_FILE: 'synthetic-file' }, (async (_url: unknown, init: RequestInit) => { body = String(init.body); return Response.json({ Credentials: c }); }) as typeof fetch, (async () => JSON.stringify({ AccessKeyId: 'synthetic', AccessKeySecret: 'synthetic' })) as any);
    expect(await issuer.issue('scope')).toEqual(c);
    const p = new URLSearchParams(body);
    expect(p.get('DurationSeconds')).toBe('900');
    expect(p.get('Policy')).toBe(legacyModerationPolicy);
    expect(JSON.parse(legacyModerationPolicy).Statement).toEqual([{ Effect: 'Allow', Action: 'yundun-greenweb:TextModerationPlus', Resource: '*' }]);
});
test('short lived credentials refresh before expiration', async () => {
    let now = 0;
    let calls = 0;
    const service = new LegacyModerationTokenService({
        configured: () => true,
        issue: async () => {
            calls++;
            return { ...c, Expiration: new Date(now + 180000).toISOString() };
        },
    }, () => now);
    await service.token(a);
    now = 59999;
    await service.token(a);
    expect(calls).toBe(1);
    now = 60000;
    await service.token(a);
    expect(calls).toBe(2);
});
test('expired or insufficiently valid credentials fail closed', async () => {
    for (const expiration of [0, 120000, NaN]) {
        const service = new LegacyModerationTokenService({
            configured: () => true,
            issue: async () => ({ ...c, Expiration: Number.isNaN(expiration) ? 'invalid' : new Date(expiration).toISOString() }),
        }, () => 0);
        await expect(service.token(a)).rejects.toMatchObject({ code: 'moderation_token_unavailable' });
    }
});
test('slow in flight issuance remains single flight beyond cache duration', async () => {
    let now = 0;
    let calls = 0;
    let resolve!: (value: typeof c) => void;
    const service = new LegacyModerationTokenService({
        configured: () => true,
        issue: () => {
            calls++;
            return new Promise<typeof c>(done => { resolve = done; });
        },
    }, () => now);
    const first = service.token(a);
    await Promise.resolve();
    now = 900000;
    const second = service.token(a);
    resolve(c);
    await Promise.all([first, second]);
    expect(calls).toBe(1);
});
