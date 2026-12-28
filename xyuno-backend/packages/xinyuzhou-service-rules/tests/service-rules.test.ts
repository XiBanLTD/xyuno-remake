import test from 'node:test';
import assert from 'node:assert/strict';
import { directionNames, serviceApiById, serviceApiDirections, serviceApiRules, serviceApis, serviceApisOf, validateServiceApiIds, type ServiceApiRule } from '../src/service-apis.js';
import { authorizedByRules, compileRules } from '../src/rules.js';

test('catalog ids are unique, direction-prefixed and indexed by id', () => {
  assert.equal(new Set(serviceApis.map(api => api.id)).size, serviceApis.length);
  assert.equal(serviceApiById.size, serviceApis.length);
  for (const api of serviceApis) {
    assert.ok(api.id.startsWith(api.direction === 'business-to-client' ? 'b2c.' : 'c2b.'), api.id);
    assert.ok(api.module && api.name && api.methods.length && api.path.startsWith('/'), api.id);
    assert.equal(serviceApiById.get(api.id), api);
  }
  for (const direction of serviceApiDirections) {
    assert.ok(directionNames[direction]);
    assert.ok(serviceApisOf(direction).length > 0);
  }
  assert.equal(serviceApisOf('business-to-client').length + serviceApisOf('client-to-business').length, serviceApis.length);
});

test('published ids stay stable', () => {
  // Saved authorizations reference these ids; removing or renaming one silently revokes an operator's choice.
  for (const id of ['b2c.accounts.list', 'b2c.announcements.publish', 'c2b.case.events', 'c2b.case.generation-results', 'c2b.taxonomy.read', 'c2b.taxonomy.snapshot']) {
    assert.ok(serviceApiById.has(id), id);
  }
  assert.deepEqual(serviceApiDirections, ['business-to-client', 'client-to-business']);
});

test('validateServiceApiIds accepts only unique ids of the same direction', () => {
  assert.equal(validateServiceApiIds('client-to-business', ['c2b.case.events']), true);
  assert.equal(validateServiceApiIds('client-to-business', []), true);
  assert.equal(validateServiceApiIds('client-to-business', ['c2b.case.events', 'c2b.case.events']), false);
  assert.equal(validateServiceApiIds('client-to-business', ['b2c.accounts.list']), false);
  assert.equal(validateServiceApiIds('client-to-business', ['c2b.nope']), false);
  assert.equal(validateServiceApiIds('sideways', []), false);
  assert.equal(validateServiceApiIds('client-to-business', 'c2b.case.events'), false);
  assert.equal(validateServiceApiIds('client-to-business', [1]), false);
});

test('serviceApiRules lists every catalogued API of the direction in catalog order', () => {
  const none = serviceApiRules('client-to-business', []);
  assert.equal(none.length, serviceApisOf('client-to-business').length);
  assert.ok(none.every(rule => !rule.allowed));
  assert.deepEqual(none.map(rule => rule.id), serviceApisOf('client-to-business').map(api => api.id));
  const one = serviceApiRules('client-to-business', ['c2b.case.events']);
  assert.deepEqual(one.filter(rule => rule.allowed).map(rule => rule.id), ['c2b.case.events']);
  assert.deepEqual(serviceApiRules('client-to-business', ['c2b.case.events']), one, 'equal choices give equal rules');
  assert.throws(() => serviceApiRules('client-to-business', ['b2c.accounts.list']));
});

test('compileRules and authorizedByRules decide by the most specific catalogued path', () => {
  const taxonomy = compileRules(serviceApiRules('client-to-business', ['c2b.taxonomy.read']));
  assert.equal(authorizedByRules(taxonomy, 'GET', '/internal/v1/taxonomy'), true);
  assert.equal(authorizedByRules(taxonomy, 'HEAD', '/internal/v1/taxonomy'), true);
  assert.equal(authorizedByRules(taxonomy, 'GET', '/internal/v1/taxonomy/'), true);
  assert.equal(authorizedByRules(taxonomy, 'GET', '/internal/v1/taxonomy/snapshot'), false);
  assert.equal(authorizedByRules(taxonomy, 'POST', '/internal/v1/taxonomy'), false);
  assert.equal(authorizedByRules(taxonomy, 'GET', '/internal/v1/unknown'), false);
  assert.equal(authorizedByRules(undefined, 'GET', '/anything'), true, 'unconfigured directions keep their defaults');
});

test('path parameters match one segment and literals win over parameters', () => {
  const rules: ServiceApiRule[] = [
    { id: 'a', methods: ['GET'], path: '/x/:id', allowed: true },
    { id: 'b', methods: ['GET'], path: '/x/special', allowed: false },
    { id: 'c', methods: ['GET'], path: '/y/a.b', allowed: true },
  ];
  const compiled = compileRules(rules);
  assert.equal(authorizedByRules(compiled, 'GET', '/x/one'), true);
  assert.equal(authorizedByRules(compiled, 'GET', '/x/special'), false);
  assert.equal(authorizedByRules(compiled, 'GET', '/x/one/two'), false);
  assert.equal(authorizedByRules(compiled, 'GET', '/y/a.b'), true);
  assert.equal(authorizedByRules(compiled, 'GET', '/y/aXb'), false, 'dots are literal');
});
