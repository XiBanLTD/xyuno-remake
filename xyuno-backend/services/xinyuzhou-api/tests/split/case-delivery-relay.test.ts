import test from 'node:test';
import assert from 'node:assert/strict';
import {CaseDelivery} from '../../src/business/case-delivery/service.js';
import type {CaseDeliveryRepository, ClaimedCaseEvent} from '../../src/business/ports/case-delivery.js';
import {CaseArchiveConflict, type CaseArchiveEvent} from '../../src/shared/case-archive.js';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function claimedEvent(caseId: string, version: number, domain: 'review' | 'support' = 'review'): ClaimedCaseEvent {
    return {generation: '1', event: {domain, case_id: caseId, version: String(version)} as CaseArchiveEvent};
}

class MemoryRepository implements CaseDeliveryRepository {
    readonly claims: (number | undefined)[] = [];
    readonly acknowledged: string[] = [];
    readonly blocked: string[] = [];
    constructor(private queue: ClaimedCaseEvent[]) {}
    async pending() { return []; }
    async claimForConfirmation() { return undefined; }
    async claim(limit = 8) {
        this.claims.push(limit);
        return this.queue.splice(0, limit);
    }
    async block(version: string) { this.blocked.push(version); return true; }
    async acknowledge(version: string) { this.acknowledged.push(version); return true; }
}

test('groups run concurrently while one case stays serial in version order', async () => {
    // Claim order interleaves the cases and puts case a's versions out of order.
    const repository = new MemoryRepository([
        claimedEvent('a', 3), claimedEvent('b', 4), claimedEvent('a', 1), claimedEvent('b', 6), claimedEvent('a', 2), claimedEvent('b', 5),
    ]);
    const log: string[] = [];
    const running = new Map<string, number>();
    let overlap = false;
    const relay = new CaseDelivery(repository, async event => {
        running.set(event.case_id, (running.get(event.case_id) ?? 0) + 1);
        assert.equal(running.get(event.case_id), 1, 'same case must not overlap');
        if ([...running.values()].reduce((sum, count) => sum + count, 0) > 1) overlap = true;
        log.push(`start ${event.case_id}${event.version}`);
        await tick();
        await tick();
        log.push(`end ${event.case_id}${event.version}`);
        running.set(event.case_id, running.get(event.case_id)! - 1);
    }, {batch: 8, concurrency: 2});
    await relay.resume();
    assert.equal(overlap, true);
    for (const [caseId, versions] of [['a', [1, 2, 3]], ['b', [4, 5, 6]]] as const)
        assert.deepEqual(log.filter(entry => entry.startsWith(`start ${caseId}`)), versions.map(version => `start ${caseId}${version}`));
    assert.deepEqual(repository.acknowledged.filter(version => Number(version) <= 3), ['1', '2', '3']);
    assert.deepEqual(repository.acknowledged.filter(version => Number(version) >= 4), ['4', '5', '6']);
});

test('default options claim 8 and send one event at a time in claim order', async () => {
    const repository = new MemoryRepository([claimedEvent('a', 1), claimedEvent('b', 2), claimedEvent('a', 3), claimedEvent('c', 4)]);
    const log: string[] = [];
    let active = 0;
    await new CaseDelivery(repository, async event => {
        assert.equal(++active, 1);
        await tick();
        log.push(event.version);
        active--;
    }).resume();
    assert.deepEqual(repository.claims, [8]);
    // Groups queue by first appearance (a, b, c); inside a group by version.
    assert.deepEqual(log, ['1', '3', '2', '4']);
    assert.deepEqual(repository.acknowledged, ['1', '3', '2', '4']);
});

test('same case id in different domains is a separate group', async () => {
    const repository = new MemoryRepository([claimedEvent('x', 1, 'review'), claimedEvent('x', 2, 'support')]);
    let active = 0, peak = 0;
    await new CaseDelivery(repository, async () => {
        peak = Math.max(peak, ++active);
        await tick();
        active--;
    }, {batch: 8, concurrency: 2}).resume();
    assert.equal(peak, 2);
});

test('a full batch without failures keeps claiming until a short batch', async () => {
    const repository = new MemoryRepository(Array.from({length: 5}, (_, index) => claimedEvent(`c${index}`, index + 1)));
    await new CaseDelivery(repository, async () => {}, {batch: 2, concurrency: 2}).resume();
    assert.deepEqual(repository.claims, [2, 2, 2]);
    assert.equal(repository.acknowledged.length, 5);
});

test('a failure ends the loop, later events of the same case still run, and the error is aggregated', async () => {
    const repository = new MemoryRepository([claimedEvent('a', 1), claimedEvent('a', 2), claimedEvent('b', 3), claimedEvent('c', 4)]);
    const delivered: string[] = [];
    const relay = new CaseDelivery(repository, async event => {
        if (event.version === '1') throw new CaseArchiveConflict('conflict');
        delivered.push(event.version);
    }, {batch: 4, concurrency: 2});
    await assert.rejects(relay.resume(), (error: unknown) => error instanceof AggregateError
        && error.message === 'Case archive deliveries remain unresolved' && error.errors.length === 1);
    assert.deepEqual(repository.claims, [4]);
    assert.deepEqual(repository.blocked, ['1']);
    assert.deepEqual(delivered.sort(), ['2', '3', '4']);
    assert.deepEqual(repository.acknowledged.sort(), ['2', '3', '4']);
});

test('events are skipped 20 seconds after claim and the trigger stops after 10 seconds', async () => {
    let clock = 0;
    const repository = new MemoryRepository([claimedEvent('a', 1), claimedEvent('a', 2), claimedEvent('b', 3), claimedEvent('c', 4)]);
    const delivered: string[] = [];
    await new CaseDelivery(repository, async event => {
        delivered.push(event.version);
        clock += 21_000;
    }, {batch: 4, concurrency: 1, now: () => clock}).resume();
    assert.deepEqual(delivered, ['1']);
    assert.deepEqual(repository.acknowledged, ['1']);
    assert.deepEqual(repository.blocked, []);
    assert.deepEqual(repository.claims, [4]);
});

test('claiming stops once the trigger has run more than 10 seconds', async () => {
    let clock = 0;
    const repository = new MemoryRepository(Array.from({length: 6}, (_, index) => claimedEvent(`c${index}`, index + 1)));
    await new CaseDelivery(repository, async () => { clock += 3_000; }, {batch: 2, concurrency: 1, now: () => clock}).resume();
    assert.deepEqual(repository.claims, [2, 2]);
    assert.equal(repository.acknowledged.length, 4);
});
