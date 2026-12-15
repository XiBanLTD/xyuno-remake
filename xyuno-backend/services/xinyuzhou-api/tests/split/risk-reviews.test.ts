import test from 'node:test';
import assert from 'node:assert/strict';
import { RiskReviews } from '../../src/business/security-audit/risk-reviews.js';
import type { RiskReviewStore, RiskReview } from '../../src/business/ports/risk-reviews.js';
const actor = { id: 'r', role: 'reviewer', tenant_id: 't', permissions: ['product.security-risk.review'] };
function fixture() {
    let row: RiskReview = { id: 'order', audit_record_id: 'audit', tenant_id: 't', account_id: 'a', direction: 'output', revision: 0, state: 'pending', reason: null, reviewer_id: null, decided_at: null, created_at: '2026-12-14' };
    const store: RiskReviewStore = { open: async () => row, list: async () => [row], summary: async () => ({ pending: 1, confirmed: 0, dismissed: 0, confirmed_user_violations: 0, model_output_confirmed: 0 }), get: async (_id, tenant) => tenant && tenant !== row.tenant_id ? undefined : row, decide: async (_id, tenant, revision, conclusion, reason, who) => { if (tenant !== row.tenant_id || revision !== row.revision || row.state !== 'pending')
            return undefined; row = { ...row, state: conclusion, revision: revision + 1, reason, reviewer_id: who }; return row; } };
    return new RiskReviews(store);
}
test('risk review rejects ordinary admins and foreign tenant lists', async () => {
    const s = fixture();
    await assert.rejects(s.detail({ ...actor, role: 'admin' }, 'order'));
    await assert.rejects(s.list(actor, new URLSearchParams('tenant_id=other')));
    await assert.rejects(s.detail({ ...actor, tenant_id: 'other' }, 'order'));
});
test('output confirmation never becomes user violation and stale decisions fail', async () => {
    const s = fixture();
    const result = await s.decide(actor, 'order', { revision: 0, conclusion: 'confirmed', reason: '人工确认模型输出' });
    assert.equal(result.counts_as_user_violation, false);
    assert.equal(result.revision, 1);
    assert.equal(result.reviewer_id, 'r');
    await assert.rejects(s.decide(actor, 'order', { revision: 0, conclusion: 'dismissed', reason: '覆盖' }));
    await assert.rejects(s.decide(actor, 'order', { revision: 1, conclusion: 'confirmed', reason: '' }));
});
