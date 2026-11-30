import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceApis, serviceApiRules, validateServiceApiIds, serviceApiDirections } from 'xinyuzhou-api/shared/service-apis';
import { accessLogPaths } from 'xinyuzhou-api/api/middleware/access-log-paths';
import { authorizedByRules, compileRules } from 'xinyuzhou-api/api/direct-authorization';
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
  ];
  assert.deepEqual(serviceApis.filter(api => api.module === '公告管理').map(api => [api.id, api.methods[0], api.path]),
    expected.map(([suffix, method, path]) => ['b2c.announcements.' + suffix, method, path]));
  const previous = serviceApiRules('business-to-client', ['b2c.accounts.list']);
  assert.equal(previous.filter(rule => rule.id.startsWith('b2c.announcements.')).length, 7);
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

// Business-owned or Service Admin-owned routes that never cross the communication nodes.
const notForwarded = [
  '/admin/v1/product/user-summaries', '/admin/v1/product/data-access/settings', '/admin/v1/product/data-access/status',
];
test('every product admin route that Business forwards to the Client is in the catalog', () => {
  const catalogued = new Set(serviceApis.filter(api => api.direction === 'business-to-client')
    .map(api => api.path.replace('/internal/v1/business-admin', '/admin/v1').replace(/:[a-z_]+/g, ':id')));
  const missing = accessLogPaths.filter(path => path.startsWith('/admin/v1/product/') && !notForwarded.includes(path) && !catalogued.has(path));
  assert.deepEqual(missing, [], 'add these routes to the service API catalog (or to notForwarded when Business serves them itself)');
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
