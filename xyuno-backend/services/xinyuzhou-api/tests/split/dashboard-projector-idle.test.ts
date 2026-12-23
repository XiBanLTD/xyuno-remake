import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {DashboardActivity} from '../../src/business/security-audit/dashboard-activity.js';
import {
  DashboardProjector, PROJECTOR_BACKFILL_CHUNK, PROJECTOR_BATCH_SIZE, PROJECTOR_BUSY_MAX_RECORDS, projectorBudget,
} from '../../src/business/security-audit/dashboard-projector.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import type {DashboardBackfillResult, DashboardBatchResult, DashboardIndexStore} from '../../src/business/ports/dashboard-index.js';
import {propertyRuns} from './helpers/property.js';

const BATCH_MS = 35;
interface Request {start: number; end: number}
interface Backfill {first: boolean; depthBefore: number; enqueued: number; depthAfter: number; writesInTick: number}
interface Batch {start: number; limit: number; claimed: number}
interface TickRecord {
  startedAt: number; claimed: number; maxRecords: number; batches: Batch[]; backfills: Backfill[];
  arrival: number | undefined;
}
const SPEED_UP_MS = (seconds: number) => seconds * 1000;
/**
 * A store with the contract of DashboardIndexStore: a queue, a backlog the version upgrade still has to enqueue, backfill pages that
 * wait while the queue holds a full page, and batches that take 35 ms. Dashboard requests arrive and finish at the stated times,
 * as the clock passes them at the end of each batch.
 */
class Simulation implements DashboardIndexStore {
  now = 0;
  queue: number;
  backlog: number;
  writes = 0;
  tickWrites = 0;
  current: TickRecord | undefined;
  private calls = 0;
  private cursor = 0;
  private readonly events: {time: number; kind: 'start' | 'end'; id: number}[];
  private readonly open = new Map<number, {finish: () => void; done: Promise<unknown>}>();
  readonly activity = new DashboardActivity(() => this.now);
  constructor(queue: number, backlog: number, private readonly realtime: number[], requests: Request[]) {
    this.queue = queue;
    this.backlog = backlog;
    this.events = requests.flatMap((request, id) => [
      {time: request.start, kind: 'start' as const, id}, {time: request.end, kind: 'end' as const, id},
    ]).sort((a, b) => a.time - b.time || (a.kind === b.kind ? a.id - b.id : a.kind === 'start' ? -1 : 1));
  }
  /** Moves the clock to `to`, applying every request event up to it in order. */
  async advance(to: number) {
    while (this.cursor < this.events.length && this.events[this.cursor].time <= to) {
      const event = this.events[this.cursor++];
      this.now = Math.max(this.now, event.time);
      if (event.kind === 'start') {
        let finish!: () => void;
        const gate = new Promise<void>(resolve => { finish = resolve; });
        this.open.set(event.id, {finish, done: this.activity.track(() => gate)});
        if (this.current && this.current.arrival === undefined) this.current.arrival = event.time;
      } else {
        const request = this.open.get(event.id)!;
        request.finish();
        await request.done;
      }
    }
    this.now = Math.max(this.now, to);
  }
  private realtimeWrite() {
    const n = this.realtime[this.calls++ % this.realtime.length];
    this.queue += n; this.writes += n; this.tickWrites += n;
  }
  async backfill(limit: number): Promise<DashboardBackfillResult> {
    this.realtimeWrite();
    const depthBefore = this.queue;
    let enqueued = 0, complete = this.backlog === 0;
    if (!complete && depthBefore < limit) {
      enqueued = Math.min(limit, this.backlog);
      this.backlog -= enqueued;
      this.queue += enqueued;
      complete = enqueued < limit;
    }
    this.current!.backfills.push({
      first: this.current!.backfills.length === 0, depthBefore, enqueued, depthAfter: this.queue, writesInTick: this.tickWrites,
    });
    return {enqueued, complete};
  }
  async projectBatch(limit: number): Promise<DashboardBatchResult> {
    this.realtimeWrite();
    const start = this.now;
    const claimed = Math.min(limit, this.queue);
    this.queue -= claimed;
    await this.advance(this.now + BATCH_MS);
    this.current!.batches.push({start, limit, claimed});
    return {claimed, written: claimed};
  }
  /** One trigger at `at` (or later when the previous one overran), with the budget the composition root would compute. */
  async trigger(at: number, seconds: number, max: number): Promise<TickRecord> {
    await this.advance(Math.max(at, this.now));
    const budget = projectorBudget(this.activity, seconds, max);
    this.tickWrites = 0;
    const record: TickRecord = {
      startedAt: this.now, claimed: 0, maxRecords: budget.maxRecords, batches: [], backfills: [], arrival: undefined,
    };
    this.current = record;
    record.claimed = (await new DashboardProjector(this).tick(budget)).claimed;
    this.current = undefined;
    return record;
  }
}
/** The idle rule written from the timeline alone, without the activity class. */
function idleAt(requests: Request[], at: number, seconds: number) {
  const active = requests.some(request => request.start <= at && request.end > at);
  const lastEnd = Math.max(0, ...requests.filter(request => request.end <= at && request.start <= at).map(request => request.end));
  return !active && at - lastEnd > SPEED_UP_MS(seconds);
}
const requestsArbitrary = fc.array(fc.record({start: fc.integer({min: 0, max: 600_000}), length: fc.integer({min: 0, max: 90_000})}), {maxLength: 6})
  .map(items => items.map(({start, length}) => ({start, end: start + length})));
// Feature: capacity-remediation, Property 18: 空闲提速的处理上限
test('Property 18: a trigger claims at most 2,000 records when busy and at most the idle maximum when idle, stops after the current batch when a request arrives, and never queues a backfill behind a full queue', {timeout: 120000}, async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({min: 5, max: 3600}), fc.integer({min: 2000, max: 50000}), requestsArbitrary,
    fc.array(fc.integer({min: 0, max: 700_000}), {minLength: 1, maxLength: 8}),
    fc.integer({min: 0, max: 30000}), fc.integer({min: 0, max: 200000}), fc.array(fc.constantFrom(0, 0, 0, 1, 50, 300), {minLength: 1, maxLength: 7}),
    async (seconds, max, requests, triggers, queue, backlog, realtime) => {
      const simulation = new Simulation(queue, backlog, realtime, requests);
      for (const at of [...triggers].sort((a, b) => a - b)) {
        const idleExpected = idleAt(requests, Math.max(at, simulation.now), seconds);
        const record = await simulation.trigger(at, seconds, max);
        // The speed-up applies exactly when the timeline says so, and the budget is fixed when the trigger starts.
        assert.equal(record.maxRecords, idleExpected ? max : PROJECTOR_BUSY_MAX_RECORDS);
        assert.ok(record.claimed <= record.maxRecords, `claimed ${record.claimed} of ${record.maxRecords}`);
        assert.equal(record.claimed, record.batches.reduce((sum, batch) => sum + batch.claimed, 0));
        for (const batch of record.batches) assert.ok(batch.limit <= PROJECTOR_BATCH_SIZE && batch.claimed <= batch.limit);
        // A request that arrives during an idle trigger lets only the batch in progress finish.
        if (idleExpected && record.arrival !== undefined)
          assert.deepEqual(record.batches.filter(batch => batch.start >= record.arrival!), []);
        // Backfill never adds to a queue that holds a full page; after a drained batch the queue is the page plus the realtime writes.
        for (const backfill of record.backfills) {
          if (backfill.enqueued > 0) assert.ok(backfill.depthBefore < PROJECTOR_BACKFILL_CHUNK);
          assert.ok(backfill.enqueued <= PROJECTOR_BACKFILL_CHUNK);
          if (!backfill.first) assert.ok(backfill.depthAfter <= PROJECTOR_BACKFILL_CHUNK + backfill.writesInTick);
        }
      }
    }), propertyRuns);
});
test('a trigger with a large queue claims exactly the budget: 2,000 when busy, the idle maximum when idle, in batches of at most 1,000', async () => {
  const idle = new Simulation(100000, 0, [0], []);
  idle.now = 61_000;
  const idleRun = await idle.trigger(61_000, 60, 2500);
  assert.equal(idleRun.claimed, 2500);
  assert.deepEqual(idleRun.batches.map(batch => batch.claimed), [1000, 1000, 500]);
  const busy = new Simulation(100000, 0, [0], [{start: 59_000, end: 59_500}]);
  const busyRun = await busy.trigger(60_000, 5, 50000);
  assert.equal(busyRun.claimed, 2000);
  assert.deepEqual(busyRun.batches.map(batch => batch.claimed), [1000, 1000]);
  const ten = new Simulation(100000, 0, [0], []);
  assert.equal((await ten.trigger(120_000, 60, 10000)).claimed, 10000);
});
test('the first trigger after start counts as busy: the start of the process is the end of the latest request', async () => {
  let clock = 1_000_000;
  const activity = new DashboardActivity(() => clock);
  assert.equal(projectorBudget(activity, 60, 10000).maxRecords, 2000);
  clock += 60_000;
  assert.equal(projectorBudget(activity, 60, 10000).maxRecords, 2000, 'exactly 60 s is not more than 60 s');
  clock += 1;
  assert.equal(projectorBudget(activity, 60, 10000).maxRecords, 10000);
  // The shortest and the longest configurable idle time.
  const fresh = new DashboardActivity(() => clock);
  clock += 5000;
  assert.equal(projectorBudget(fresh, 5, 50000).maxRecords, 2000);
  clock += 1;
  assert.equal(projectorBudget(fresh, 5, 50000).maxRecords, 50000);
  assert.equal(projectorBudget(fresh, 3600, 50000).maxRecords, 2000);
  // Through the real trigger: nothing speeds up before the idle time has passed since the start.
  const simulation = new Simulation(100000, 0, [0], []);
  assert.equal((await simulation.trigger(1, 60, 10000)).claimed, 2000);
});
test('keepGoing turns false when a request starts during an idle trigger and stays true for a busy one', async () => {
  let clock = 0;
  const activity = new DashboardActivity(() => clock);
  clock = 120_000;
  const idle = projectorBudget(activity, 60, 10000);
  assert.equal(idle.keepGoing(), true);
  let release!: () => void;
  const request = activity.track(() => new Promise<void>(resolve => { release = resolve; }));
  assert.equal(idle.keepGoing(), false, 'a request in flight');
  release();
  await request;
  assert.equal(idle.keepGoing(), false, 'the request just ended');
  clock += 1_000_000;
  assert.equal(idle.keepGoing(), true, 'idle again');
  clock = 120_000 + 1_000_000 + 10;
  const busy = projectorBudget(new DashboardActivity(() => clock), 60, 10000);
  clock += 10_000_000;
  assert.equal(busy.keepGoing(), true, 'a trigger that started busy keeps its budget');
});
test('DashboardActivity counts concurrent requests and records the end of a request that failed', async () => {
  let clock = 0;
  const activity = new DashboardActivity(() => clock);
  clock = 100_000;
  const releases: (() => void)[] = [];
  const first = activity.track(() => new Promise<void>(resolve => releases.push(resolve)));
  const second = activity.track(() => new Promise<void>(resolve => releases.push(resolve)));
  clock = 200_000;
  releases[0](); await first;
  assert.equal(activity.idle(-1), false, 'one request is still in flight');
  clock = 300_000;
  releases[1](); await second;
  assert.equal(activity.idle(-1), true);
  clock = 300_000 + 60_000;
  assert.equal(activity.idle(60), false);
  clock += 1;
  assert.equal(activity.idle(60), true);
  const failing = activity.track(async () => { throw new Error('store failure'); });
  await assert.rejects(failing, /store failure/);
  assert.equal(activity.idle(60), false, 'the failed request ended just now');
  assert.equal(await activity.track(async () => 7), 7);
});
const root = {id: 'root', role: 'superadmin'};
const projection = {
  total: 0, risk_count: 0, linked_count: 0, stages: [], technical_confirmed_count: 0,
  observed_start: null, observed_end: null, with_content_count: 0, missing_content_count: 0, invalid_scan_result_count: 0,
};
test('dashboard(), dashboardRecords() and the export keep the activity busy while the store works', async () => {
  const activity = new DashboardActivity(() => 0);
  const inFlight: boolean[] = [];
  const probe = <T>(value: T) => async () => { inFlight.push(activity.idle(-1) === false); return value; };
  const store = {
    dashboard: probe(projection), read: probe({}), statistics: probe({}),
    dashboardRecords: probe({total: 0, items: []}), recordAccess: async () => {},
  };
  const service = new SecurityAudit(store as never, {configured: () => false, read: async () => { throw Error('no cloud'); }}, undefined, undefined, activity);
  assert.equal(activity.idle(-1), true);
  await service.dashboard(root);
  assert.equal(inFlight.length, 3, 'dashboard, read and statistics');
  const filter = {dimension: 'all', scenario: 'all', metric: 'total'} as never;
  await service.dashboardRecords(root, filter);
  await service.dashboardRecords(root, filter, undefined, undefined, true);
  assert.equal(inFlight.length, 5);
  assert.ok(inFlight.every(Boolean), 'every store call ran inside a tracked request');
  assert.equal(activity.idle(-1), true, 'nothing stays in flight afterwards');
  // A request that is refused before it reaches the store, and one whose store call fails, leave no request in flight.
  await assert.rejects(service.dashboard(root, 'bad-dimension'));
  const failing = new SecurityAudit({...store, dashboard: async () => { throw new Error('store failure'); }} as never,
    {configured: () => false, read: async () => { throw Error('no cloud'); }}, undefined, undefined, activity);
  await assert.rejects(failing.dashboard(root), /store failure/);
  assert.equal(activity.idle(-1), true);
});
