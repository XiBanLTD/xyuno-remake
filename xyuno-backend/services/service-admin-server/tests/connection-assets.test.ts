import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogAssets, readiness, validateCatalog, validateProfile } from '../src/business/connection-profiles.js';

const scope = { environment: 'test', direction: 'business-to-client' as const };
const bindings = ['business', 'client'].map((node_id, i) => ({
  node_id, role: i ? 'receiver' as const : 'caller' as const,
  certificate_ref: 'cert-v1', trust_ref: 'ca-v1', credential_ref: 'credential-v1'
}));
const profile = validateProfile({ ...scope, profile_id: 'composed', label: '通信连接',
  endpoint_refs: ['endpoint-v1'], timeout_profile_ref: 'timeout-v1', bindings });
const catalog = validateCatalog({
  nodes: bindings.map((b, i) => ({ node_id: b.node_id, environment: 'test', fingerprint256: String(i + 1).repeat(64) })),
  profiles: [],
  assets: {
    endpoints: [{ ...scope, ref: 'endpoint-v1', node_id: 'client', address: '192.0.2.10', port: 8443, servername: 'client.test', label: 'Client入口' }], timeouts: [{ ...scope, ref: 'timeout-v1' }],
    bindings: bindings.map((b) => ({ ...b, ...scope }))
  }
});

test('explicit trust assets allow new profile combinations without pre-enrolling a whole profile', () => {
  assert.equal(readiness(catalog, profile), null);
  assert.equal(catalog.profiles.length, 0);
  assert.equal(catalogAssets(catalog).bindings.length, 2);
  assert.equal(catalogAssets(catalog).endpoints[0].address, '192.0.2.10');
  assert.equal(catalogAssets(catalog).endpoints[0].port, 8443);
  assert.ok(readiness(catalog, { ...profile, endpoint_refs: ['unregistered'] }));
  assert.ok(readiness(catalog, { ...profile, environment: 'other' }));
  assert.ok(readiness(catalog, { ...profile, bindings: profile.bindings.map((b) => ({ ...b, credential_ref: 'other' })) }));
});

test('draft parser rejects executable URLs, embedded secrets, latest references and incomplete roles', () => {
  assert.throws(() => validateProfile({ ...profile, endpoint_refs: ['https://example.test'] }));
  assert.throws(() => validateProfile({ ...profile, endpoint_refs: ['endpoint-latest'] }));
  assert.throws(() => validateProfile({ ...profile, bindings: [{ ...bindings[0], private_key: 'secret' }, bindings[1]] }));
  assert.throws(() => validateProfile({ ...profile, bindings: [bindings[0]] }));
  assert.ok(readiness(validateCatalog({ nodes: [], profiles: [] }), profile));
});
