import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceApis, serviceApiRules, validateServiceApiIds, serviceApiDirections } from '@xinyuzhou/service-rules/service-apis';
import { accessLogPaths } from '../../xinyuzhou-api/src/api/middleware/access-log-paths.js';
// The path predicates Business itself uses to decide which admin routes it answers locally (api/business-admin-routes.ts).
import { securityAuditPath } from '../../xinyuzhou-api/src/api/security-audit/admin.js';
import { isWorkflowPath } from '../../xinyuzhou-api/src/api/cases/workflows.js';
import { promptPath } from '../../xinyuzhou-api/src/api/prompts.js';
import { taxonomyPath } from '../../xinyuzhou-api/src/api/taxonomy.js';
import { userSummaryPath } from '../../xinyuzhou-api/src/api/ingest/user-summaries.js';
import { accountHistoryPath } from '../../xinyuzhou-api/src/api/ingest/account-history.js';
import { dataAccessSettingsPath } from '../../xinyuzhou-api/src/api/ingest/ingest-settings.js';
import { dataAccessStatusPath } from '../../xinyuzhou-api/src/api/ingest/ingest-metrics.js';
import { ownsWebSocketPath } from '../../xinyuzhou-api/src/api/route-policy.js';
import { authorizedByRules, compileRules } from '@xinyuzhou/service-rules/rules';
// @ts-expect-error The node is plain JavaScript without declarations.
import { compileAuthorization, authorizedApi } from '../../communication-node/config.mjs';
// @ts-expect-error The node is plain JavaScript without declarations.
import { route } from '../../communication-node/transport.mjs';

test('catalog ids are unique, direction-prefixed and every rule is accepted by the communication node', () => {
  assert.equal(new Set(serviceApis.map(api => api.id)).size, serviceApis.length);
  for (const api of serviceApis) {
    assert.ok(api.id.startsWith(api.direction === 'business-to-client' ? 'b2c.' : 'c2b.'), api.id);
    assert.ok(api.module && api.name && api.methods.length, api.id);
  }
  for (const direction of serviceApiDirections) {
    const ids = serviceApis.filter(api => api.direction === direction).map(api => api.id);
    assert.equal(compileAuthorization({ rules: serviceApiRules(direction, ids) }).length, ids.length);
  }
});

test('announcement authorization registers each real operation separately and keeps old configured choices closed', () => {
  const base = '/internal/v1/business-admin/product/announcements';
  const expected = [
    ['list', 'GET', base], ['detail', 'GET', base + '/:id'], ['create', 'POST', base],
    ['update', 'PATCH', base + '/:id'], ['delete', 'DELETE', base + '/:id'],
    ['publish', 'POST', base + '/:id/publish'], ['offline', 'POST', base + '/:id/offline'],
    ['schedule', 'POST', base + '/:id/schedule'], ['unschedule', 'POST', base + '/:id/unschedule'],
  ];
  assert.deepEqual(serviceApis.filter(api => api.module === '公告管理').map(api => [api.id, api.methods[0], api.path]),
    expected.map(([suffix, method, path]) => ['b2c.announcements.' + suffix, method, path]));
  const previous = serviceApiRules('business-to-client', ['b2c.accounts.list']);
  assert.equal(previous.filter(rule => rule.id.startsWith('b2c.announcements.')).length, expected.length);
  assert.ok(previous.filter(rule => rule.id.startsWith('b2c.announcements.')).every(rule => !rule.allowed));
  const oldProfile = previous.filter(rule => !rule.id.startsWith('b2c.announcements.'));
  for (const [suffix, method, path] of expected) {
    const url = path!.replace(':id', 'announcement-1');
    assert.equal(authorizedApi(compileAuthorization({rules: previous}), method, url), false);
    assert.equal(authorizedApi(compileAuthorization({rules: oldProfile}), method, url), false, 'old activated profiles do not acquire new APIs');
    assert.equal(authorizedByRules(compileRules(previous), method!, url), false);
    const selected = serviceApiRules('business-to-client', ['b2c.announcements.' + suffix]);
    assert.equal(authorizedApi(compileAuthorization({rules: selected}), method, url), true);
    assert.equal(authorizedByRules(compileRules(selected), method!, url), true);
    assert.equal(authorizedApi(compileAuthorization({rules: selected}), 'PUT', url), false);
    assert.equal(authorizedApi(compileAuthorization({rules: selected}), method, url + '/extra'), false);
  }
  assert.equal(authorizedApi(undefined, 'GET', base), true, 'never-configured nodes keep their established defaults');
  assert.equal(authorizedByRules(undefined, 'GET', base), true, 'unconfigured direct directions keep their established defaults');
});

test('generation result batch has a separate Client-to-Business choice and the moderation monitor stays local', () => {
  const batch = '/internal/v1/generation-reviews/case-results';
  const direction = 'client-to-business';
  assert.equal(route(direction, {method:'POST',url:batch}), true);
  assert.equal(route(direction, {method:'GET',url:batch}), false);
  assert.equal(route('business-to-client', {method:'POST',url:batch}), false);
  const enabled = compileAuthorization({rules:serviceApiRules(direction, ['c2b.case.generation-results'])});
  const legacy = compileAuthorization({rules:serviceApiRules(direction, ['c2b.case.results'])});
  assert.equal(authorizedApi(enabled, 'POST', batch), true);
  assert.equal(authorizedApi(legacy, 'POST', batch), false);
  const monitor = '/admin/v1/product/security-audit/monitor';
  assert.ok(accessLogPaths.includes(monitor));
  assert.equal(serviceApis.some(api=>api.path.endsWith('/product/security-audit/monitor')), false);
  assert.equal(route('business-to-client', {method:'GET',url:monitor}), false);
});

test('taxonomy GET choices belong to Client-to-Business and catalog management stays in Business', () => {
  const direction = 'client-to-business';
  const options = '/internal/v1/taxonomy';
  const snapshot = options+'/snapshot';
  const listOnly = compileAuthorization({rules:serviceApiRules(direction, ['c2b.taxonomy.read'])});
  const snapshotOnly = compileAuthorization({rules:serviceApiRules(direction, ['c2b.taxonomy.snapshot'])});
  for(const methodPath of [options,snapshot]) {
    assert.equal(route(direction, {method:'GET',url:methodPath}), true);
    assert.equal(route(direction, {method:'POST',url:methodPath}), false);
    assert.equal(route('business-to-client', {method:'GET',url:methodPath}), false);
  }
  assert.equal(authorizedApi(listOnly,'GET',options),true);
  assert.equal(authorizedApi(listOnly,'GET',snapshot),false);
  assert.equal(authorizedApi(snapshotOnly,'GET',snapshot),true);
  assert.equal(authorizedApi(snapshotOnly,'GET',options),false);
  for(const path of ['/admin/v1/product/taxonomy','/admin/v1/product/taxonomy/:id'])
    assert.equal(serviceApis.some(api=>api.path===path.replace('/admin/v1','/internal/v1/business-admin')),false);
});

test('block receipts are separately authorized only from Client to Business', () => {
  const blocked = '/internal/v1/inference-moderation/blocked';
  const direction = 'client-to-business';
  const authorized = compileAuthorization({rules:serviceApiRules(direction, ['c2b.guardrails.blocked'])});
  const unavailableOnly = compileAuthorization({rules:serviceApiRules(direction, ['c2b.guardrails.unavailable'])});
  assert.equal(route(direction, {method:'POST',url:blocked}), true);
  assert.equal(route(direction, {method:'GET',url:blocked}), false);
  assert.equal(route('business-to-client', {method:'POST',url:blocked}), false);
  assert.equal(authorizedApi(authorized, 'POST', blocked), true);
  assert.equal(authorizedApi(unavailableOnly, 'POST', blocked), false);
});

test('every catalogued API passes the node path allowlist and is authorized by its own choice only', () => {
  const sample = (path: string) => path.replace(/:[a-z_]+/g, 'sample');
  for (const api of serviceApis) {
    for (const method of api.methods) assert.ok(route(api.direction, { url: sample(api.path), method }), `${api.id} ${method} is refused by the node allowlist`);
    const rules = compileAuthorization({ rules: serviceApiRules(api.direction, [api.id]) });
    for (const method of api.methods) assert.ok(authorizedApi(rules, method, sample(api.path)), `${api.id} ${method}`);
    assert.equal(authorizedApi(rules, 'TRACE', sample(api.path)), false);
    // Choosing nothing refuses it; choosing only another API (even one whose pattern also matches) refuses it too.
    const none = compileAuthorization({ rules: serviceApiRules(api.direction, []) });
    for (const method of api.methods) assert.equal(authorizedApi(none, method, sample(api.path)), false, `${api.id} with nothing chosen`);
    for (const other of serviceApis.filter(o => o.direction === api.direction && o.id !== api.id)) {
      const only = compileAuthorization({ rules: serviceApiRules(api.direction, [other.id]) });
      for (const method of api.methods) assert.equal(authorizedApi(only, method, sample(api.path)), false, `${other.id} must not authorize ${api.id} ${method}`);
    }
  }
});

test('a list of ids is validated: unknown ids, duplicates and the other direction are refused', () => {
  assert.equal(validateServiceApiIds('client-to-business', ['c2b.case.events']), true);
  assert.equal(validateServiceApiIds('client-to-business', ['c2b.case.events', 'c2b.case.events']), false);
  assert.equal(validateServiceApiIds('client-to-business', ['b2c.accounts.list']), false);
  assert.equal(validateServiceApiIds('client-to-business', ['c2b.nope']), false);
  assert.equal(validateServiceApiIds('sideways', []), false);
  assert.equal(validateServiceApiIds('client-to-business', 'c2b.case.events'), false);
  // Every catalogued API is listed so that a node can judge a path by its most specific entry.
  const none = serviceApiRules('client-to-business', []);
  assert.equal(none.length, serviceApis.filter(api => api.direction === 'client-to-business').length);
  assert.ok(none.every(rule => rule.allowed === false));
  assert.deepEqual(serviceApiRules('client-to-business', ['c2b.case.events']).filter(rule => rule.allowed).map(rule => rule.id), ['c2b.case.events']);
  assert.throws(() => serviceApiRules('client-to-business', ['b2c.accounts.list']));
});

// Admin routes Business answers itself and never forwards to the Client. Most use the predicates Business routes by; the two below have no
// exported predicate (`contentVerificationPath` is private to business-admin-routes.ts, the archive route lives inside caseAdmin).
const contentVerificationPath = /^\/admin\/v1\/product\/content-provenance\/(?:inspect|verifications)(?:\/|$)/;
const caseArchivePath = /^\/admin\/v1\/product\/(?:reviews|creators|reports|participations|withdrawals)\/[^/]+\/archive$/;
const businessLocal = (path: string) =>
  [securityAuditPath, isWorkflowPath, promptPath, taxonomyPath, userSummaryPath, accountHistoryPath, dataAccessSettingsPath, dataAccessStatusPath,
    contentVerificationPath, caseArchivePath].some(match => typeof match === 'function' ? match(path) : match.test(path)) ||
  path === '/admin/v1/product/session' || ownsWebSocketPath('business-admin', path);
// Forwarded paths the catalog covers under another entry: Business forwards `announcements/summary`, which the Client answers inside the
// announcement detail route, so the detail choice authorizes it. It is not listed separately so that existing authorizations behave as before.
const coveredByAnotherEntry = ['/admin/v1/product/announcements/summary'];
test('every product admin route that Business forwards to the Client is in the catalog', () => {
  const catalogued = new Set(serviceApis.filter(api => api.direction === 'business-to-client')
    .map(api => api.path.replace('/internal/v1/business-admin', '/admin/v1').replace(/:[a-z_]+/g, ':id')));
  const missing = accessLogPaths.filter(path => path.startsWith('/admin/v1/product/') && !businessLocal(path) && !coveredByAnotherEntry.includes(path) && !catalogued.has(path));
  assert.deepEqual(missing, [], 'add these routes to the service API catalog (or recognise them in businessLocal when Business serves them itself)');
});

test('the local test switch judges every API exactly as the communication node does', () => {
  const sample = (path: string) => path.replace(/:[a-z_]+/g, 'sample');
  const probes = ['/internal/v1/business-admin/product/accounts/export', '/internal/v1/business-admin/product/accounts/x/sk', '/internal/v1/unknown/path',
    '/internal/v1/case-results/review', '/internal/v1/ingest/entities/'];
  for (const direction of serviceApiDirections) {
    const catalog = serviceApis.filter(api => api.direction === direction);
    const choices = [[], catalog.map(api => api.id), ...catalog.map(api => [api.id]), catalog.filter((_, index) => index % 2).map(api => api.id)];
    for (const ids of choices) {
      const rules = serviceApiRules(direction, ids);
      const node = compileAuthorization({ rules }), local = compileRules(rules);
      for (const api of catalog) for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD'])
        for (const url of [sample(api.path), sample(api.path) + '?x=1'])
          assert.equal(authorizedByRules(local, method, url.split('?')[0]!), authorizedApi(node, method, url), `${direction} ${method} ${url}`);
      for (const url of probes) assert.equal(authorizedByRules(local, 'GET', url), authorizedApi(node, 'GET', url), url);
    }
  }
});
