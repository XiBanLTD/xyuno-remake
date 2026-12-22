import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {CaseDelivery} from '../../src/business/case-delivery/service.js';
import {PgCaseDelivery} from '../../src/data/case-delivery/repository.js';
import {Database} from '../../src/data/database.js';
import {migrateComponent} from '../../src/data/migrations/runner.js';
import {ClientCaseDelivery} from '../../src/runtime/case-delivery.js';
import {CaseArchiveConflict} from '../../src/shared/case-archive.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

/** Real repository that records what the relay claimed and how each lease-checked write ended. */
class SpyDelivery extends PgCaseDelivery {
    readonly claims: number[] = [];
    readonly acknowledged: {version: string; ok: boolean}[] = [];
    readonly blocked: {version: string; ok: boolean}[] = [];
    override async claim(limit?: number) {
        const claimed = await super.claim(limit);
        this.claims.push(claimed.length);
        return claimed;
    }
    override async acknowledge(version: string, generation: string) {
        const ok = await super.acknowledge(version, generation);
        this.acknowledged.push({version, ok});
        return ok;
    }
    override async block(version: string, generation: string) {
        const ok = await super.block(version, generation);
        this.blocked.push({version, ok});
        return ok;
    }
}

async function fixture(t: TestContext) {
    const cluster = await localCaseDatabase();
    const db = new Database(cluster.config);
    t.after(async () => {
        await db.close();
        await cluster.close();
    });
    await db.migrate();
    await db.transaction(client => migrateComponent(client, 'product', db.schema));
    await db.query('UPDATE case_archive_settings SET enabled=true');
    return db;
}

/** Inserts one pending event per entry, in order, so versions follow the given case sequence. */
async function seed(db: Database, caseIds: string[]) {
    await db.query(`INSERT INTO case_archive_submissions(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence)
        SELECT DISTINCT 'review',c,'attempt','tenant-1','account-1',now(),'{}'::jsonb FROM unnest($1::text[]) AS c`, [caseIds]);
    const {rows} = await db.query<{version: string; case_id: string}>(`INSERT INTO case_archive_outbox(domain,case_id,attempt_id,operation,status,outcome)
        SELECT 'review',c,'attempt','seed','pending','{}'::jsonb FROM unnest($1::text[]) WITH ORDINALITY AS t(c,n) ORDER BY n
        RETURNING version::text,case_id`, [caseIds]);
    return rows.sort((a, b) => Number(BigInt(a.version) - BigInt(b.version)));
}

interface OutboxRow {version: string; acknowledged: boolean; blocked: boolean; leased: boolean; generation: string}
async function outbox(db: Database) {
    const {rows} = await db.query<OutboxRow>(`SELECT version::text, acknowledged_at IS NOT NULL AS acknowledged,
        retry_after='infinity' AS blocked, retry_after>clock_timestamp() AND retry_after<'infinity' AS leased,
        lease_generation::text AS generation FROM case_archive_outbox ORDER BY version`);
    return new Map(rows.map(row => [row.version, row]));
}
const expireLease = (db: Database, version: string) => db.query(
    "UPDATE case_archive_outbox SET retry_after=clock_timestamp()-interval '1 second' WHERE version=$1", [version]);
async function waitFor(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    while (!await condition()) {
        assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
        await sleep(20);
    }
}

test('70 pending events are drained by one resume in claims of 32, 32 and 6, in version order per case', async t => {
    const db = await fixture(t);
    const events = await seed(db, Array.from({length: 70}, (_, index) => `case-${index % 10}`));
    const repository = new SpyDelivery(db);
    const started: string[] = [];
    let active = 0, peak = 0;
    await new CaseDelivery(repository, async event => {
        peak = Math.max(peak, ++active);
        started.push(event.version);
        await sleep(2);
        active--;
    }, {batch: 32, concurrency: 4}).resume();

    assert.deepEqual(repository.claims, [32, 32, 6]);
    assert.ok(peak > 1 && peak <= 4, `peak concurrency ${peak}`);
    assert.equal(repository.acknowledged.length, 70);
    assert.ok(repository.acknowledged.every(entry => entry.ok));
    assert.deepEqual(repository.blocked, []);
    assert.ok([...(await outbox(db)).values()].every(row => row.acknowledged && !row.blocked));
    for (const caseId of new Set(events.map(event => event.case_id))) {
        const versions = events.filter(event => event.case_id === caseId).map(event => event.version);
        assert.deepEqual(started.filter(version => versions.includes(version)), versions, `${caseId} send order`);
        assert.deepEqual(repository.acknowledged.map(entry => entry.version).filter(version => versions.includes(version)),
            versions, `${caseId} acknowledge order`);
    }
});

test('a failed event stops further claims, keeps its lease, and is claimed again once the lease expires', async t => {
    const db = await fixture(t);
    const events = await seed(db, Array.from({length: 20}, (_, index) => `case-${index % 5}`));
    const failing = events[1].version;
    const repository = new SpyDelivery(db);
    const delivered: string[] = [];
    const failingRelay = new CaseDelivery(repository, async event => {
        if (event.version === failing) throw Error('Business unavailable');
        delivered.push(event.version);
    }, {batch: 8, concurrency: 2});
    await assert.rejects(failingRelay.resume(), (error: unknown) => error instanceof AggregateError && error.errors.length === 1);

    assert.deepEqual(repository.claims, [8]);
    assert.equal(delivered.length, 7);
    assert.deepEqual(repository.blocked, []);
    const afterFailure = await outbox(db);
    assert.deepEqual(afterFailure.get(failing), {version: failing, acknowledged: false, blocked: false, leased: true, generation: '1'});
    assert.equal([...afterFailure.values()].filter(row => row.generation === '0').length, 12, 'the next batch was not claimed');

    // Once the lease has run out, the next trigger claims the failed event again together with the untouched ones.
    await expireLease(db, failing);
    const retried: string[] = [];
    await new CaseDelivery(new SpyDelivery(db), async event => { retried.push(event.version); }, {batch: 8, concurrency: 2}).resume();
    assert.equal(retried.length, 13);
    assert.ok(retried.includes(failing));
    const final = await outbox(db);
    assert.deepEqual([final.get(failing)!.acknowledged, final.get(failing)!.blocked, final.get(failing)!.generation], [true, false, '2']);
    assert.ok([...final.values()].every(row => row.acknowledged));
});

test('a case conflict blocks the event for good and later claims skip it', async t => {
    const db = await fixture(t);
    const events = await seed(db, ['case-a', 'case-b', 'case-c']);
    const conflicting = events[0].version;
    const repository = new SpyDelivery(db);
    await assert.rejects(new CaseDelivery(repository, async event => {
        if (event.version === conflicting) throw new CaseArchiveConflict('conflict');
    }, {batch: 8, concurrency: 2}).resume(), (error: unknown) => error instanceof AggregateError && error.errors[0] instanceof CaseArchiveConflict);

    assert.deepEqual(repository.blocked, [{version: conflicting, ok: true}]);
    const rows = await outbox(db);
    assert.deepEqual(rows.get(conflicting), {version: conflicting, acknowledged: false, blocked: true, leased: false, generation: '1'});
    assert.deepEqual(repository.acknowledged.map(entry => entry.version).sort(), [events[1].version, events[2].version].sort());

    const later = new SpyDelivery(db);
    await new CaseDelivery(later, async () => assert.fail('a blocked event must not be sent again')).resume();
    assert.deepEqual(later.claims, [0]);
    assert.deepEqual(await later.claim(), []);
    assert.equal((await outbox(db)).get(conflicting)!.blocked, true);
});

test('acknowledge and block are refused when another worker has re-claimed the event during the send', async t => {
    const db = await fixture(t);
    const [stolenAck, stolenBlock, healthy] = await seed(db, ['case-a', 'case-b', 'case-c']);
    const repository = new SpyDelivery(db);
    const takeOver = (version: string) => db.query('UPDATE case_archive_outbox SET lease_generation=lease_generation+1 WHERE version=$1', [version]);
    await assert.rejects(new CaseDelivery(repository, async event => {
        if (event.version === stolenAck.version) await takeOver(event.version);
        if (event.version === stolenBlock.version) {
            await takeOver(event.version);
            throw new CaseArchiveConflict('conflict');
        }
    }, {batch: 8, concurrency: 1}).resume(), AggregateError);

    assert.deepEqual(repository.acknowledged.sort((a, b) => Number(BigInt(a.version) - BigInt(b.version))), [
        {version: stolenAck.version, ok: false}, {version: healthy.version, ok: true}]);
    assert.deepEqual(repository.blocked, [{version: stolenBlock.version, ok: false}]);
    const rows = await outbox(db);
    assert.deepEqual(rows.get(stolenAck.version), {version: stolenAck.version, acknowledged: false, blocked: false, leased: true, generation: '2'});
    assert.deepEqual(rows.get(stolenBlock.version), {version: stolenBlock.version, acknowledged: false, blocked: false, leased: true, generation: '2'});
    assert.equal(rows.get(healthy.version)!.acknowledged, true);
});

test('events not sent within 20 seconds of the claim stay leased: no acknowledge, no block, reclaimed after expiry', async t => {
    const db = await fixture(t);
    const events = await seed(db, ['case-a', 'case-b', 'case-c', 'case-d', 'case-e', 'case-f']);
    let clock = 0;
    const repository = new SpyDelivery(db);
    const delivered: string[] = [];
    await new CaseDelivery(repository, async event => {
        delivered.push(event.version);
        clock += 21_000;
    }, {batch: 6, concurrency: 1, now: () => clock}).resume();

    assert.deepEqual(delivered, [events[0].version]);
    assert.deepEqual(repository.claims, [6]);
    assert.deepEqual(repository.acknowledged, [{version: events[0].version, ok: true}]);
    assert.deepEqual(repository.blocked, []);
    const rows = await outbox(db);
    for (const {version} of events.slice(1))
        assert.deepEqual(rows.get(version), {version, acknowledged: false, blocked: false, leased: true, generation: '1'});

    // The skipped events do not hold anything back: once their lease runs out a later trigger sends them.
    for (const {version} of events.slice(1)) await expireLease(db, version);
    const later: string[] = [];
    await new CaseDelivery(new SpyDelivery(db), async event => { later.push(event.version); }, {batch: 6, concurrency: 2}).resume();
    assert.deepEqual(later.sort(), events.slice(1).map(event => event.version).sort());
    assert.ok([...(await outbox(db)).values()].every(row => row.acknowledged));
});

test('no new batch is claimed once a trigger has run for more than 10 seconds', async t => {
    const db = await fixture(t);
    const events = await seed(db, ['case-a', 'case-b', 'case-c', 'case-d', 'case-e', 'case-f']);
    let clock = 0;
    const repository = new SpyDelivery(db);
    await new CaseDelivery(repository, async () => { clock += 6_000; }, {batch: 2, concurrency: 1, now: () => clock}).resume();

    assert.deepEqual(repository.claims, [2]);
    const rows = await outbox(db);
    assert.deepEqual(events.map(event => rows.get(event.version)!.acknowledged), [true, true, false, false, false, false]);
    assert.deepEqual(events.slice(2).map(event => rows.get(event.version)!.generation), ['0', '0', '0', '0']);
});

test('the 2 second timer never overlaps resumes and passes batch and concurrency to the claim', async t => {
    const db = await fixture(t);
    const received: string[] = [];
    let inFlight = 0, peak = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const business: Server = createServer((request, response) => {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', async () => {
            peak = Math.max(peak, ++inFlight);
            const {event_id: eventId} = JSON.parse(body) as {event_id: string};
            await gate;
            received.push(eventId);
            inFlight--;
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({code: 'ok', data: {event_id: eventId}}));
        });
    });
    await new Promise<void>(resolve => business.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { business.closeAllConnections(); business.close(() => resolve()); }));
    const peer = {origin: `http://127.0.0.1:${(business.address() as AddressInfo).port}`, token: 'x'.repeat(32), timeoutMs: 20_000};

    const events = await seed(db, ['case-a', 'case-b', 'case-c', 'case-d', 'case-e', 'case-f']);
    const delivery = new ClientCaseDelivery(db, peer, {batch: 2, concurrency: 2});
    t.mock.timers.enable({apis: ['setInterval']});
    await delivery.start();
    const acknowledged = async () => (await db.query('SELECT count(*)::int AS n FROM case_archive_outbox WHERE acknowledged_at IS NOT NULL')).rows[0].n;

    t.mock.timers.tick(2000);
    await waitFor(() => inFlight === 2, 'the first batch to reach Business');
    assert.equal([...(await outbox(db)).values()].filter(row => row.generation === '1').length, 2, 'one claim takes exactly the configured batch');
    // Two more timer ticks fire while the first resume is still waiting on Business.
    t.mock.timers.tick(2000);
    t.mock.timers.tick(2000);
    await sleep(200);
    assert.equal(peak, 2, 'a second resume would have sent more events concurrently');
    assert.equal([...(await outbox(db)).values()].filter(row => row.generation === '1').length, 2, 'no second claim while the first resume is running');

    release();
    await waitFor(async () => await acknowledged() === 6, 'the full batches to keep draining in one trigger');
    assert.equal(peak, 2);
    assert.deepEqual(received.sort(), events.map(event => `case:${event.version}`).sort());

    // The finished resume clears the guard, so the next tick starts a new one.
    const later = await seed(db, ['case-g', 'case-h']);
    await waitFor(async () => {
        t.mock.timers.tick(2000);
        return await acknowledged() === 8;
    }, 'a later tick to deliver new events');
    assert.deepEqual(received.filter(id => later.some(event => id === `case:${event.version}`)).sort(), later.map(event => `case:${event.version}`).sort());
    await delivery.close();
});
