import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createBusinessAdmin} from '../../src/runtime/business-admin.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {listen, send, jsonHeaders} from './helpers/route-characterization.js';

/**
 * Characterization of the routes the Business Admin runtime mounts on the case archive listener (`createBusinessAdmin(...).caseListener(token)`):
 * the two fixed routes of the listener, the moderation, taxonomy, ingest and case-result routes the runtime attaches, and what the listener
 * answers for everything else. The listener uses Express's own routing (case-sensitive since Q13/D3 用户 2026-12-28 授权（T13-9）, trailing slash tolerated), which these rows pin.
 * Bodies are invalid on purpose: a request that reaches its handler is refused by validation, one that does not is a 404.
 */
const token = 'case-archive-token-case-archive-token-12';
const auth = {Authorization: 'Bearer ' + token};
const resources: (() => Promise<void>)[] = [];
let port = 0;

before(async () => {
 const fixture = await localCaseDatabase();
 resources.push(() => fixture.close());
 const prepare = new Database(fixture.config);
 await migrateCaseSchema(prepare);
 await prepare.close();
 const runtime = createBusinessAdmin(fixture.config, 'http://127.0.0.1:1', undefined, undefined, token);
 resources.push(runtime.close);
 const server = await listen(runtime.caseListener(token));
 resources.push(server.close);
 port = server.port;
 // A runtime without the case archive does not mount a listener at all.
 const plain = createBusinessAdmin(fixture.config, 'http://127.0.0.1:1', undefined, undefined);
 resources.push(plain.close);
 assert.throws(() => plain.caseListener(token), /not configured/);
 assert.throws(() => runtime.caseListener(token + 'x'), /not configured/);
});
after(async () => { for (const close of resources.reverse()) await close().catch(() => {}); });

type Row = {title: string; method: string; target: string; headers?: Record<string, string>; body?: string; status: number; code?: string};
async function check(row: Row) {
 const observed = await send(port, row.method, row.target, {headers: row.headers ?? auth, body: row.body});
 const label = row.title + ' [' + row.method + ' ' + row.target + ']';
 assert.equal(observed.status, row.status, label + ' status; body=' + observed.text);
 if (row.code !== undefined) assert.equal(observed.json?.error?.code ?? observed.json?.code, row.code, label + ' code');
 return observed;
}
const json = (body: string) => ({headers: {...auth, ...jsonHeaders}, body});

test('every route needs the internal token first, known or not', async () => {
 for (const target of ['/internal/v1/communication-check', '/internal/v1/case-events', '/internal/v1/taxonomy', '/internal/v1/ingest/settings', '/internal/v1/nowhere', '/'])
  for (const headers of [{}, {Authorization: 'Bearer wrong-wrong-wrong-wrong-wrong-wrong-wrong'}, {Authorization: token}])
   await check({title: 'no valid token', method: 'GET', target, headers, status: 401, code: 'unauthorized'});
});

test('routes of the listener itself', async () => {
 const rows: Row[] = [
  {title: 'connectivity probe', method: 'POST', target: '/internal/v1/communication-check', status: 200},
  {title: 'probe case', method: 'POST', target: '/Internal/V1/Communication-Check', status: 404, code: 'not_found'}, // Q13/D3 用户 2026-12-28 授权（T13-9）：原来 200
  {title: 'probe trailing slash', method: 'POST', target: '/internal/v1/communication-check/', status: 200},
  {title: 'probe GET', method: 'GET', target: '/internal/v1/communication-check', status: 404, code: 'not_found'},
  {title: 'case events need a JSON event', method: 'POST', target: '/internal/v1/case-events', ...json('{}'), status: 400, code: 'invalid_case_event'},
  {title: 'case events trailing slash', method: 'POST', target: '/internal/v1/case-events/', ...json('{}'), status: 400, code: 'invalid_case_event'},
  {title: 'case events case', method: 'POST', target: '/internal/v1/Case-Events', ...json('{}'), status: 404, code: 'not_found'}, // Q13/D3 用户 2026-12-28 授权（T13-9）：原来 400
  {title: 'case events GET', method: 'GET', target: '/internal/v1/case-events', status: 404, code: 'not_found'},
  {title: 'case events invalid JSON', method: 'POST', target: '/internal/v1/case-events', ...json('{'), status: 400, code: 'invalid_request'},
  {title: 'unknown path', method: 'GET', target: '/internal/v1/nowhere', status: 404, code: 'not_found'},
  {title: 'root', method: 'GET', target: '/', status: 404, code: 'not_found'},
  {title: 'double slash is another path', method: 'POST', target: '/internal/v1//case-events', ...json('{}'), status: 404, code: 'not_found'},
 ];
 for (const row of rows) await check(row);
});

test('routes the runtime attaches: moderation, taxonomy, ingest and case results', async () => {
 const rows: Row[] = [
  // Moderation.
  {title: 'guardrail policy', method: 'GET', target: '/internal/v1/guardrail-policies/p1', status: 200},
  {title: 'guardrail policy trailing slash', method: 'GET', target: '/internal/v1/guardrail-policies/p1/', status: 200},
  {title: 'guardrail policy case', method: 'GET', target: '/Internal/V1/Guardrail-Policies/p1', status: 404, code: 'not_found'}, // Q13/D3 用户 2026-12-28 授权（T13-9）：原来 200
  {title: 'guardrail policy without a ref', method: 'GET', target: '/internal/v1/guardrail-policies', status: 404, code: 'not_found'},
  {title: 'guardrail policy POST', method: 'POST', target: '/internal/v1/guardrail-policies/p1', ...json('{}'), status: 404, code: 'not_found'},
  {title: 'moderation check', method: 'POST', target: '/internal/v1/inference-moderation', ...json('{}'), status: 400, code: 'invalid_moderation'},
  {title: 'moderation check trailing slash', method: 'POST', target: '/internal/v1/inference-moderation/', ...json('{}'), status: 400, code: 'invalid_moderation'},
  {title: 'moderation unavailable event', method: 'POST', target: '/internal/v1/inference-moderation/unavailable', ...json('{}'), status: 400, code: 'invalid_moderation'},
  {title: 'moderation blocked event', method: 'POST', target: '/internal/v1/inference-moderation/blocked', ...json('{}'), status: 400, code: 'invalid_moderation'},
  {title: 'moderation other child', method: 'POST', target: '/internal/v1/inference-moderation/other', ...json('{}'), status: 404, code: 'not_found'},
  {title: 'moderation GET', method: 'GET', target: '/internal/v1/inference-moderation', status: 404, code: 'not_found'},
  // Taxonomy.
  {title: 'taxonomy snapshot', method: 'GET', target: '/internal/v1/taxonomy/snapshot', status: 200},
  {title: 'taxonomy snapshot trailing slash', method: 'GET', target: '/internal/v1/taxonomy/snapshot/', status: 200},
  {title: 'taxonomy list', method: 'GET', target: '/internal/v1/taxonomy', status: 400, code: 'invalid_query'},
  {title: 'taxonomy POST', method: 'POST', target: '/internal/v1/taxonomy', ...json('{}'), status: 404, code: 'not_found'},
  // Ingest.
  {title: 'user summaries', method: 'POST', target: '/internal/v1/ingest/entities', ...json('{}'), status: 400},
  {title: 'user summaries GET', method: 'GET', target: '/internal/v1/ingest/entities', status: 404, code: 'not_found'},
  {title: 'ingest settings', method: 'GET', target: '/internal/v1/ingest/settings', status: 200},
  {title: 'ingest settings POST', method: 'POST', target: '/internal/v1/ingest/settings', ...json('{}'), status: 404, code: 'not_found'},
  {title: 'ingest metrics', method: 'POST', target: '/internal/v1/ingest/metrics', ...json('{}'), status: 400},
  {title: 'ingest checkpoints', method: 'POST', target: '/internal/v1/ingest/checkpoints', ...json('{}'), status: 400},
  {title: 'ingest metrics GET', method: 'GET', target: '/internal/v1/ingest/metrics', status: 404, code: 'not_found'},
  // Case results and generation notifications exist with the workflow service.
  {title: 'case result read', method: 'GET', target: '/internal/v1/case-results/review/c1', status: 404, code: 'case_not_found'},
  {title: 'case result unknown domain', method: 'GET', target: '/internal/v1/case-results/nowhere/c1', status: 400},
  {title: 'case result needs both segments', method: 'GET', target: '/internal/v1/case-results/review', status: 404, code: 'not_found'},
  {title: 'case result POST', method: 'POST', target: '/internal/v1/case-results/review/c1', ...json('{}'), status: 404, code: 'not_found'},
  {title: 'generation case results', method: 'POST', target: '/internal/v1/generation-reviews/case-results', ...json('{}'), status: 400},
  {title: 'generation case results GET', method: 'GET', target: '/internal/v1/generation-reviews/case-results', status: 404, code: 'not_found'},
  {title: 'generation notifications', method: 'POST', target: '/internal/v1/generation-reviews/result-notifications', ...json('{}'), status: 400},
  {title: 'generation notifications trailing slash', method: 'POST', target: '/internal/v1/generation-reviews/result-notifications/', ...json('{}'), status: 400},
  {title: 'generation notifications GET', method: 'GET', target: '/internal/v1/generation-reviews/result-notifications', status: 404, code: 'not_found'},
 ];
 for (const row of rows) await check(row);
});
