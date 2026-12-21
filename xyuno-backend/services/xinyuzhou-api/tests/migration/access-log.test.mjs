import test from 'node:test';
import assert from 'node:assert/strict';
import { routeLabel } from '../../src/api/middleware/access-log.js';

// One concrete request per Business admin dispatcher branch that previously fell
// through to "unmatched". Keep this table in step with new admin routes.
const businessRoutes = [
  ['/admin/v1/product/session', '/admin/v1/product/session'],
  ['/admin/v1/product/accounts/create', '/admin/v1/product/accounts/create'],
  ['/admin/v1/product/accounts/acct_1/history', '/admin/v1/product/accounts/:id/history'],
  ['/admin/v1/product/accounts/acct_1/summary', '/admin/v1/product/accounts/:id/summary'],
  ['/admin/v1/product/user-summaries/export', '/admin/v1/product/user-summaries/export'],
  ['/admin/v1/product/user-summaries/acct_1', '/admin/v1/product/user-summaries/:id'],
  ['/admin/v1/product/security-audit-links', '/admin/v1/product/security-audit-links'],
  ['/admin/v1/product/reviews/r1/archive', '/admin/v1/product/reviews/:id/archive'],
  ['/admin/v1/product/withdrawals/w1/archive', '/admin/v1/product/withdrawals/:id/archive'],
  ['/admin/v1/product/workflows', '/admin/v1/product/workflows'],
  ['/admin/v1/product/workflows/2f1c8a0e-1111-4222-8333-944445555666/publish', '/admin/v1/product/workflows/:id/publish'],
  ['/admin/v1/product/work-orders', '/admin/v1/product/work-orders'],
  ['/admin/v1/product/work-orders/summary', '/admin/v1/product/work-orders/summary'],
  ['/admin/v1/product/work-orders/notices/read', '/admin/v1/product/work-orders/notices/read'],
  ['/admin/v1/product/work-orders/counts', '/admin/v1/product/work-orders/counts'],
  ['/admin/v1/product/work-orders/workbench/trend', '/admin/v1/product/work-orders/workbench/trend'],
  ['/admin/v1/product/work-orders/workload/admin_1', '/admin/v1/product/work-orders/workload/:id'],
  ['/admin/v1/product/work-orders/2f1c8a0e-1111-4222-8333-944445555666', '/admin/v1/product/work-orders/:id'],
  ['/admin/v1/product/work-orders/2f1c8a0e-1111-4222-8333-944445555666/decide', '/admin/v1/product/work-orders/:id/decide'],
  ['/admin/v1/product/announcements/summary', '/admin/v1/product/announcements/summary'],
  ['/admin/v1/product/announcements/a1', '/admin/v1/product/announcements/:id'],
  ['/admin/v1/product/announcements/a1/unschedule', '/admin/v1/product/announcements/:id/unschedule'],
  ['/admin/v1/product/prompts', '/admin/v1/product/prompts'],
  ['/admin/v1/product/prompts/tags', '/admin/v1/product/prompts/tags'],
  ['/admin/v1/product/prompts/records/rec_1', '/admin/v1/product/prompts/records/:id'],
  ['/admin/v1/product/prompts/model-callers/prompts', '/admin/v1/product/prompts/model-callers/prompts'],
  ['/admin/v1/product/prompts/model-callers/requests/op_1', '/admin/v1/product/prompts/model-callers/requests/:id'],
  ['/admin/v1/product/prompts/model-callers/caller_1/rotate', '/admin/v1/product/prompts/model-callers/:id/rotate'],
  ['/admin/v1/product/prompts/model-connections/conn_1', '/admin/v1/product/prompts/model-connections/:id'],
  ['/admin/v1/product/prompts/deliveries/op_1', '/admin/v1/product/prompts/deliveries/:id'],
  ['/admin/v1/product/prompts/p1', '/admin/v1/product/prompts/:id'],
  ['/admin/v1/product/prompts/p1/restore-version', '/admin/v1/product/prompts/:id/restore-version'],
  ['/admin/v1/product/prompts/p1/versions/3/render', '/admin/v1/product/prompts/:id/versions/:id/render'],
  ['/admin/v1/product/prompts/p1/operations/op_1', '/admin/v1/product/prompts/:id/operations/:id'],
  ['/admin/v1/product/content-provenance/filing-settings', '/admin/v1/product/content-provenance/filing-settings'],
  ['/admin/v1/product/content-provenance/records/aigc_x/original', '/admin/v1/product/content-provenance/records/:id/original'],
  ['/admin/v1/product/content-provenance/verifications/verify_1', '/admin/v1/product/content-provenance/verifications/:id'],
  ['/admin/v1/product/security-audit/settings', '/admin/v1/product/security-audit/settings'],
  ['/admin/v1/product/security-audit/sync', '/admin/v1/product/security-audit/sync'],
  ['/admin/v1/product/security-audit/dashboard', '/admin/v1/product/security-audit/dashboard'],
  ['/admin/v1/product/security-audit/users/export', '/admin/v1/product/security-audit/users/export'],
  ['/admin/v1/product/security-audit/users/acct_1', '/admin/v1/product/security-audit/users/:id'],
  ['/admin/v1/product/security-audit/records/export', '/admin/v1/product/security-audit/records/export'],
  ['/admin/v1/product/security-audit/records/rec_1/content', '/admin/v1/product/security-audit/records/:id/content'],
  ['/admin/v1/product/security-audit/alerts/2f1c8a0e-1111-4222-8333-944445555666/claim', '/admin/v1/product/security-audit/alerts/:id/claim'],
  ['/admin/v1/product/security-audit/alert-notices/read', '/admin/v1/product/security-audit/alert-notices/read'],
  ['/admin/v1/product/security-audit/review-quality/spotchecks', '/admin/v1/product/security-audit/review-quality/spotchecks'],
  ['/admin/v1/product/security-audit/risk-reviews/rr_1/appeal', '/admin/v1/product/security-audit/risk-reviews/:id/appeal'],
  ['/admin/v1/product/tickets/events/ws', '/admin/v1/product/tickets/events/ws'],
  ['/integrations/v1/prompts/p1/versions/2/file', '/integrations/v1/prompts/:id/versions/:id/file'],
  ['/internal/v1/case-events', '/internal/v1/case-events'],
  ['/internal/v1/guardrail-policies/ref_1', '/internal/v1/guardrail-policies/:id'],
  ['/internal/v1/ingest/entities', '/internal/v1/ingest/entities'],
  ['/internal/v1/generation-reviews', '/internal/v1/generation-reviews'],
  ['/internal/v1/business-admin/product/work-orders/counts', '/internal/v1/business-admin/product/work-orders/counts'],
];

test('access log labels every Business admin route with its template, never the raw path', () => {
  for (const [path, label] of businessRoutes) assert.equal(routeLabel(path), label, path);
});

test('access log treats one trailing slash as the same operation', () => {
  assert.equal(routeLabel('/admin/v1/product/work-orders/'), '/admin/v1/product/work-orders');
  assert.equal(routeLabel('/admin/v1/product/accounts/acct_1/history/'), '/admin/v1/product/accounts/:id/history');
  assert.equal(routeLabel('/'), 'unmatched');
});

test('unknown paths stay unmatched instead of exposing identifiers', () => {
  assert.equal(routeLabel('/admin/v1/product/unknown/13800000000'), 'unmatched');
  assert.equal(routeLabel('/admin/v1/product/prompts/p1/unknown-action'), 'unmatched');
});
