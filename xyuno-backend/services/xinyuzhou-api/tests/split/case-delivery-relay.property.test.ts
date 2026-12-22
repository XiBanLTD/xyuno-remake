import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import {CaseDelivery} from '../../src/business/case-delivery/service.js';
import type {CaseDeliveryRepository, ClaimedCaseEvent} from '../../src/business/ports/case-delivery.js';
import {CaseArchiveConflict, type CaseArchiveEvent} from '../../src/shared/case-archive.js';
import {propertyRuns} from './helpers/property.js';

type Outcome = 'success' | 'failure' | 'conflict';
interface Spec {
    version: bigint;
    domain: 'review' | 'support';
    caseId: string;
    outcome: Outcome;
    /** Number of scheduler steps one send takes (its duration). */
    steps: number;
}
interface Interval { version: bigint; key: string; start: number; end: number }

const specArbitrary = fc.uniqueArray(fc.record({
    // Beyond 2^53 so that a Number-based comparison would misorder versions.
    version: fc.bigInt({min: 1n, max: 2n ** 70n}),
    domain: fc.constantFrom('review', 'support'),
    caseId: fc.constantFrom('a', 'b', 'c', 'd', 'e'),
    outcome: fc.constantFrom<Outcome>('success', 'failure', 'conflict'),
    steps: fc.integer({min: 1, max: 3}),
}), {selector: spec => spec.version, maxLength: 30});

class RecordingRepository implements CaseDeliveryRepository {
    readonly claims: number[] = [];
    readonly acknowledged = new Map<string, number>();
    readonly blocked = new Map<string, number>();
    constructor(private queue: ClaimedCaseEvent[]) {}
    async pending() { return []; }
    async claimForConfirmation() { return undefined; }
    async claim(limit = 8) { this.claims.push(limit); return this.queue.splice(0, limit); }
    async block(version: string) { this.blocked.set(version, (this.blocked.get(version) ?? 0) + 1); return true; }
    async acknowledge(version: string) { this.acknowledged.set(version, (this.acknowledged.get(version) ?? 0) + 1); return true; }
}

const keyOf = (spec: Pick<Spec, 'domain' | 'caseId'>) => `${spec.domain}\0${spec.caseId}`;
const overlaps = (left: Interval, right: Interval) => left.start < right.end && right.start < left.end;

// Feature: capacity-remediation, Property 9: 案卷补投的调度顺序
// Validates: Requirements 9.4, 9.5, 9.6, 9.7
test('Property 9: case delivery scheduling order', async () => {
    await fc.assert(fc.asyncProperty(specArbitrary, fc.integer({min: 1, max: 16}), fc.scheduler(), async (specs, concurrency, scheduler) => {
        const byVersion = new Map(specs.map(spec => [spec.version.toString(), spec]));
        const errors = new Map<string, Error>();
        const repository = new RecordingRepository(specs.map(spec => ({
            generation: '1',
            event: {domain: spec.domain, case_id: spec.caseId, version: spec.version.toString()} as CaseArchiveEvent,
        })));
        // One counter orders every start and end, so two sends overlap exactly when their [start, end] ranges intersect.
        let sequence = 0, inFlight = 0, peak = 0;
        const sends = new Map<string, Interval[]>();
        const relay = new CaseDelivery(repository, async event => {
            const spec = byVersion.get(event.version)!;
            const interval: Interval = {version: spec.version, key: keyOf(spec), start: sequence++, end: -1};
            const list = sends.get(event.version) ?? [];
            list.push(interval);
            sends.set(event.version, list);
            peak = Math.max(peak, ++inFlight);
            for (let step = 0; step < spec.steps; step++) await scheduler.schedule(Promise.resolve(), `${event.version}#${step}`);
            interval.end = sequence++;
            inFlight--;
            if (spec.outcome === 'success') return;
            const error = spec.outcome === 'conflict' ? new CaseArchiveConflict(`conflict ${event.version}`) : new Error(`failure ${event.version}`);
            errors.set(event.version, error);
            throw error;
        }, {batch: specs.length + 1, concurrency, now: () => 0});

        const outcome = await scheduler.waitFor(relay.resume().then(() => undefined, (error: unknown) => error));

        // 9.5: every event is sent exactly once, and the (never full) first batch ends the loop.
        assert.deepEqual(repository.claims, [specs.length + 1]);
        for (const spec of specs) assert.equal(sends.get(spec.version.toString())?.length, 1, `version ${spec.version} sent once`);
        const intervals = [...sends.values()].flat();
        assert.equal(intervals.length, specs.length);

        // 9.4: per Case_Key, sends run in ascending version order and never overlap.
        const perKey = new Map<string, Interval[]>();
        for (const interval of intervals) perKey.set(interval.key, [...(perKey.get(interval.key) ?? []), interval]);
        for (const group of perKey.values()) {
            group.sort((left, right) => left.start - right.start);
            for (let index = 1; index < group.length; index++) {
                assert.ok(group[index - 1].version < group[index].version, 'versions ascend within a Case_Key');
                assert.ok(group[index - 1].end < group[index].start, 'sends of one Case_Key do not overlap');
            }
        }

        // 9.4/9.5: at most `concurrency` sends in flight at any moment.
        assert.ok(peak <= concurrency, `peak ${peak} exceeds concurrency ${concurrency}`);

        // Different Case_Keys overlap when concurrency >= 2 and there are >= 2 Case_Keys. This holds under every
        // schedule: all min(c, groups) workers start their first send synchronously inside resume(), and the scheduler
        // releases no send before then, so the first sends of two different keys are in flight together.
        if (concurrency >= 2 && perKey.size >= 2) {
            const crossKey = intervals.some((left, index) => intervals.slice(index + 1).some(right => left.key !== right.key && overlaps(left, right)));
            assert.ok(crossKey, 'different Case_Keys overlap');
        }

        // 9.6: acknowledge once for success, block once for conflict, neither for other failures.
        for (const spec of specs) {
            const version = spec.version.toString();
            assert.equal(repository.acknowledged.get(version) ?? 0, spec.outcome === 'success' ? 1 : 0, `acknowledge ${version}`);
            assert.equal(repository.blocked.get(version) ?? 0, spec.outcome === 'conflict' ? 1 : 0, `block ${version}`);
        }

        // 9.7: the AggregateError holds exactly the failures.
        if (errors.size === 0) assert.equal(outcome, undefined);
        else {
            assert.ok(outcome instanceof AggregateError);
            assert.equal(outcome.errors.length, errors.size);
            assert.deepEqual(new Set(outcome.errors), new Set(errors.values()));
        }
    }), propertyRuns);
});
