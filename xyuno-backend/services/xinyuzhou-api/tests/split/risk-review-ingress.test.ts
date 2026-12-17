import test from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAdminIngress } from '../../src/api/router.js';
import { AdminAuthorization } from '../../src/business/auth/admin-authorization.js';
import { AdminAuthorizationController } from '../../src/api/auth/admin-authorization.js';
import { RiskReviews } from '../../src/business/security-audit/risk-reviews.js';
import { riskReviewAdmin } from '../../src/api/security-audit/risk-reviews.js';
import type { RiskReview, RiskReviewStore } from '../../src/business/ports/risk-reviews.js';

for (const role of ['superadmin', 'admin', 'dealer', 'reviewer', 'restricted']) {
  test(`trusted admin ingress risk review boundary: ${role}`, async () => {
    let reads = 0, writes = 0, bootstrap = 0, restricted = 0;
    let row: RiskReview = {id: 'review', audit_record_id: 'audit', tenant_id: 'tenant', account_id: 'account', direction: 'output', state: 'pending', revision: 0, reason: null, reviewer_id: null, decided_at: null, created_at: new Date().toISOString()};
    const store: RiskReviewStore = {
      open: async () => { throw new Error('unexpected open'); },
      list: async () => { reads++; return [row]; },
      summary: async () => { reads++; return {pending: 1, confirmed: 0, dismissed: 0, confirmed_user_violations: 0, model_output_confirmed: 0}; },
      get: async () => { reads++; return row; },
      decide: async (_id, _tenant, revision, conclusion, reason, actor) => {
        writes++; assert.equal(revision, 0);
        row = {...row, state: conclusion, reason, reviewer_id: actor, revision: 1, decided_at: new Date().toISOString()};
        return row;
      },
    };
    const authorization = new AdminAuthorizationController(new AdminAuthorization({
      bootstrap: async () => { bootstrap++; return {kind: 'ok', principal: {id: 'operator', role, tenant_id: 'tenant'}}; },
      access: async () => { throw new Error('unexpected application access'); },
    }), async () => { restricted++; throw new Error('restricted token must be rejected before lookup'); });
    const reviews = new RiskReviews(store);
    const ingress = createAdminIngress(authorization, undefined, input => riskReviewAdmin(reviews, input));
    const call = (method: string, path: string, body?: unknown) => ingress({
      method, headers: {authorization: role === 'restricted' ? 'Bearer mk-ops-fixture' : 'Bearer fixture-token'}, socket: {remoteAddress: '127.0.0.1'},
    } as IncomingMessage, new URL('http://localhost/admin/v1/product/security-audit/risk-reviews' + path), body, {getHeader: () => undefined} as unknown as ServerResponse);
    if (role === 'superadmin') {
      assert.equal((await call('GET', '') as any).items.length, 1);
      assert.equal((await call('GET', '/review') as any).state, 'pending');
      const result = await call('POST', '/review/decision', {revision: 0, conclusion: 'confirmed', reason: '人工确认'}) as any;
      assert.equal(result.state, 'confirmed');
      assert.equal(result.reviewer_id, 'operator');
      assert.equal(writes, 1);
      assert.ok(reads > 0);
    } else {
      for (const [method, path, body] of [['GET', '', undefined], ['GET', '/review', undefined], ['POST', '/review/decision', {revision: 0, conclusion: 'confirmed', reason: '拒绝'}]] as const) {
        await assert.rejects(call(method, path, body), (error: any) => error.status === 403 && error.code === 'permission_denied');
      }
      assert.equal(reads, 0);
      assert.equal(writes, 0);
    }
    assert.equal(restricted, 0);
    assert.equal(bootstrap, role === 'restricted' ? 0 : 3);
  });
}
