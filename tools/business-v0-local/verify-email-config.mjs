import assert from 'node:assert/strict';
import { localEmailAuthConfig, localRegistrationAppId } from './email-auth.mjs';
const config = localEmailAuthConfig({ origin: 'http://127.0.0.1:18084', management: 'http://127.0.0.1:19190' });
assert.equal(config.appId, localRegistrationAppId);
assert.notEqual(config.loginOnly, true);
await assert.rejects(config.mailer({ email: '1000000000@qq.com', code: '1234' }), /delivery is disabled/);
await assert.rejects(config.provision({ subject: 'local-only' }), /provisioning is disabled/);
for (const origin of ['https://example.com', 'http://127.0.0.1:18084/path', 'http://user@127.0.0.1:18084'])
  assert.throws(() => localEmailAuthConfig({ origin, management: config.management }), /loopback/);
console.log(JSON.stringify({ status: 'pass', config: 'isolated legacy EmailAuth', mail_delivery: 'disabled', provisioning: 'disabled' }));
