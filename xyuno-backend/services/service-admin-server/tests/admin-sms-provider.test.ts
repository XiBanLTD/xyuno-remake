import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { configuredAdminSms } from '../src/infrastructure/admin-sms.js';

const env = {
  ADMIN_SMS_ENABLED: 'true', ADMIN_SMS_ALIYUN_ACCESS_KEY_ID: 'test-id',
  ADMIN_SMS_ALIYUN_ACCESS_KEY_SECRET: 'test-secret', ADMIN_SMS_ALIYUN_SIGN_NAME: '测试(签名)',
  ADMIN_SMS_ALIYUN_TEMPLATE_CODE: 'SMS_TEST', ADMIN_SMS_HMAC_KEY_HEX: 'ab'.repeat(32),
  ADMIN_SMS_HOURLY_BUDGET: '20',
};
describe('Aliyun admin SMS adapter', () => {
  test('requires opt-in, complete credentials, keyed digests and a send budget', () => {
    for (const name of Object.keys(env)) assert.equal(configuredAdminSms({ ...env, [name]: '' }), undefined);
    assert.equal(configuredAdminSms({ ...env, ADMIN_SMS_HMAC_KEY_HEX: 'short' }), undefined);
    const adapter = configuredAdminSms(env)!;
    assert.match(adapter.phoneHash('+8613800000000'), /^[0-9a-f]{64}$/);
    assert.notEqual(adapter.codeHash('one', '123456'), adapter.codeHash('two', '123456'));
  });
  test('sends a signed domestic SMS with the challenge reference and template code', async () => {
    let request: URL | undefined;
    let init: RequestInit | undefined;
    const adapter = configuredAdminSms(env, async (url, options) => {
      request = new URL(url);
      init = options;
      return Response.json({ Code: 'OK' });
    })!;
    assert.equal(await adapter.send('+8613800000000', '000123', 'challenge'), 'sent');
    assert.equal(request!.host, 'dysmsapi.aliyuncs.com');
    assert.deepEqual(Object.fromEntries(request!.searchParams), {
      OutId: 'challenge', PhoneNumbers: '13800000000', SignName: env.ADMIN_SMS_ALIYUN_SIGN_NAME,
      TemplateCode: 'SMS_TEST', TemplateParam: '{"code":"000123"}',
    });
    assert.equal(init!.method, 'POST');
    assert.match(new Headers(init!.headers).get('authorization')!, /^ACS3-HMAC-SHA256 Credential=test-id,.*Signature=[a-f0-9]{64}$/);
  });
  test('distinguishes explicit refusal from uncertain results and never retries', async () => {
    for (const [outcome, respond] of [
      ['rejected', () => Response.json({ Code: 'isv.BUSINESS_LIMIT_CONTROL' })],
      ['unknown', () => new Response('invalid')],
      ['unknown', () => Response.json({ Code: 'InternalError' }, { status: 503 })],
      ['unknown', () => { throw new Error('timeout'); }],
    ] as const) {
      let calls = 0;
      const sms = configuredAdminSms(env, async () => { calls++; return respond(); })!;
      assert.equal(await sms.send('+8613800000000', '123456', 'challenge'), outcome);
      assert.equal(calls, 1);
    }
  });
});
