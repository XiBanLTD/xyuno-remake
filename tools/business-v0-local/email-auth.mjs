// Enable the fixed legacy EmailAuth schema and invitation transactions while
// keeping external mail delivery and account provisioning explicitly disabled.
export const localRegistrationAppId = 'pa_local_v0_registration';
export function localEmailAuthConfig({ origin, management }) {
  for (const value of [origin, management]) {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.origin !== value)
      throw new Error('Local registration requires explicit loopback origins');
  }
  return {
    publicOrigin: origin,
    management,
    appId: localRegistrationAppId,
    legalVersion: 'local-v0-registration-test-v1',
    sender: 'registration@xyuno.invalid',
    trustedProxyAddresses: [],
    mailer: async () => { throw new Error('Real email delivery is disabled in the isolated v0 harness'); },
    provision: async () => { throw new Error('External account provisioning is disabled in the isolated v0 harness'); },
  };
}
