import test from 'node:test';
import assert from 'node:assert/strict';
import { UserSync, type UserDataReader } from '../../src/business/ingest/user-sync.js';
import { UserSummaries } from '../../src/business/ingest/user-summaries.js';
import { accountsLocalAdmin } from '../../src/api/ingest/user-summaries.js';
import type { AccountDetail, UserData, UserSummaryStore } from '../../src/business/ports/user-summaries.js';
import type { AdminRequest } from '../../src/api/router.js';

const days = Array.from({ length: 200 }, (_, i) => ({ day: new Date(Date.UTC(2026, 10, 26 - i)).toISOString().slice(0, 10), active_ms: 1000 + i }));
const account = (detail: UserData | null) => ({ account_id: 'u1', tenant_id: 'shop', detail }) as AccountDetail;
function storeFixture(initial: UserData | null = null) {
    let data = initial;
    const errors: string[] = [];
    const store = {
        get: async () => account(data),
        claimSyncOne: async () => ({ account_id: 'u1', claimed_at: '2026-11-26' }),
        saveData: async (_id: string, _claimed: string, fresh: UserData) => { data = fresh; },
        failSync: async (_id: string, message: string) => { errors.push(message); },
    } as unknown as UserSummaryStore;
    return { store, errors, data: () => data };
}
const actor = { role: 'admin', tenant_id: 'shop' };

test('background history copy follows the existing 90-day cursor and later refresh reuses older completed days', async () => {
    const calls: (string | undefined)[] = [];
    const reader: UserDataReader = { read: async (_id, before) => {
        calls.push(before);
        const page = days.filter(day => !before || day.day < before);
        return { id: 'u1', days: page.slice(0, 90), next_day: page.length > 90 ? page[89].day : null };
    } };
    const fixture = storeFixture();
    const sync = new UserSync(fixture.store, reader);
    assert.equal(await sync.refresh('u1'), true);
    assert.deepEqual(calls, [undefined, days[89].day, days[179].day]);
    assert.deepEqual(fixture.data()?.days, days);
    calls.length = 0;
    assert.equal(await sync.refresh('u1'), true);
    assert.deepEqual(calls, [undefined], 'completed older history is reused after overlap');
    assert.deepEqual(fixture.data()?.days, days);
});

test('local detail preserves before pagination, totals and tenant isolation without reading the Client', async () => {
    const fixture = storeFixture({ id: 'u1', days, next_day: null, online_ms: 123456 });
    const service = new UserSummaries(fixture.store);
    const request = (before = '') => ({ actor, method: 'GET', path: '/admin/v1/product/accounts/u1',
        url: new URL('http://admin/admin/v1/product/accounts/u1' + (before ? '?before=' + before : '')), body: {}, requestId: undefined }) as AdminRequest;
    const first = await accountsLocalAdmin(service, request()) as UserData;
    assert.deepEqual(first.days, days.slice(0, 90));
    assert.equal(first.next_day, days[89].day);
    const second = await accountsLocalAdmin(service, request(String(first.next_day))) as UserData;
    assert.deepEqual(second.days, days.slice(90, 180));
    assert.equal(second.next_day, days[179].day);
    const last = await accountsLocalAdmin(service, request(String(second.next_day))) as UserData;
    assert.deepEqual(last.days, days.slice(180));
    assert.equal(last.next_day, null);
    assert.equal(last.online_ms, 123456);
    await assert.rejects(service.detail({ role: 'admin', tenant_id: 'other' }, 'u1', days[89].day), { code: 'not_found' });
    await assert.rejects(service.detail(actor, 'u1', 'bad-date'), { code: 'invalid_date' });
    await assert.rejects(service.list(actor, { mode: 'deep' }), { code: 'deep_search_unavailable' });
});

test('a Client cursor that does not advance fails the sync and preserves the previous complete copy', async () => {
    const previous = { id: 'u1', days: [], next_day: null };
    const fixture = storeFixture(previous);
    let calls = 0;
    const sync = new UserSync(fixture.store, { read: async () => {
        calls++;
        return { id: 'u1', days: calls === 1 ? days.slice(0, 90) : [], next_day: days[89].day };
    } });
    assert.equal(await sync.refresh('u1'), false);
    assert.equal(calls, 2);
    assert.deepEqual(fixture.data(), previous);
    assert.match(fixture.errors[0], /未向前推进/);
});
