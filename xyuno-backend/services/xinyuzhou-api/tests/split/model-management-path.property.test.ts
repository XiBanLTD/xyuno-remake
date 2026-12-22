import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {ModelRegistryController} from '../../src/api/inference/models.js';
import {propertyRuns} from './helpers/property.js';

const request = {headers: {authorization: 'Bearer fixture-token'}, method: 'GET'};
const resources = ['providers', 'models', 'procurement', 'supplier-costs'] as const;
// Identifiers include colons and the URL-encoded colon the admin client sends for public model IDs.
const identifier = fc.stringMatching(/^[a-z0-9][a-z0-9._:-]{0,11}$/);
const encodedIdentifier = fc.oneof(identifier, identifier.map(value => value.replace(':', '%3A')));
const query = fc.array(fc.tuple(fc.stringMatching(/^[a-z_]{1,6}$/), fc.string({maxLength: 8})), {maxLength: 4});
const slashes = (min: number) => fc.integer({min, max: 4}).map(count => '/'.repeat(count));

/** Records what ModelRegistryController.manage hands to the registry and to procurement. */
function harness() {
  const seen: {parts?: string[]; operation?: string; search?: URLSearchParams} = {};
  const controller = new ModelRegistryController({
    authorize: (principal: unknown) => principal,
    manage: async (parts: string[], operation: string) => { seen.parts = parts; seen.operation = operation; return {}; },
  } as never, {authorize: async () => ({})}, {
    handle: async (parts: string[], _method: string, _body: unknown, search: URLSearchParams) => { seen.parts = parts; seen.search = search; return {}; },
  } as never);
  return {controller, seen};
}

// Feature: capacity-remediation, Property 20: 管理路径的冗余斜杠
test('redundant slashes and query strings leave the management path segments and query unchanged', async () => {
  const {controller, seen} = harness();
  const arbitrary = fc.record({
    resource: fc.constantFrom(...resources),
    id: fc.option(encodedIdentifier, {nil: undefined}),
    lead: slashes(1), middle: slashes(1), trail: slashes(0),
    query,
  });
  await fc.assert(fc.asyncProperty(arbitrary, async ({resource, id, lead, middle, trail, query: pairs}) => {
    const segments = id === undefined ? [resource] : [resource, id];
    const search = new URLSearchParams(pairs).toString();
    const canonical = '/' + segments.join('/');
    const noisy = lead + segments.join(middle) + trail;
    const suffix = search ? '?' + search : '';
    // Legacy models.mjs split the raw path (query already removed) on '/' and dropped empty segments.
    const legacy = noisy.split('/').filter(Boolean);
    if (legacy[0] === 'models' && legacy[1]) legacy[1] = legacy[1].replace(/%3A/ig, ':');
    const expectedQuery = new URL(canonical + suffix, 'http://localhost').searchParams.toString();

    seen.parts = seen.search = undefined;
    await controller.manage(request, noisy + suffix, undefined);
    assert.deepEqual(seen.parts, legacy, noisy + suffix);
    if (['procurement', 'supplier-costs'].includes(resource)) assert.equal(seen.search?.toString(), expectedQuery, noisy + suffix);

    // The same request through the canonical path reaches the same handler with the same arguments.
    const noisyParts = seen.parts, noisySearch = seen.search?.toString();
    seen.parts = seen.search = undefined;
    await controller.manage(request, canonical + suffix, undefined);
    assert.deepEqual(seen.parts, noisyParts);
    assert.equal(seen.search?.toString(), noisySearch);
  }), propertyRuns);
});

test('a path starting with two slashes keeps its first segment instead of treating it as a host', async () => {
  const {controller, seen} = harness();
  await controller.manage(request, '//providers/', undefined);
  assert.deepEqual(seen.parts, ['providers']);
  assert.equal(seen.operation, 'read');
});
