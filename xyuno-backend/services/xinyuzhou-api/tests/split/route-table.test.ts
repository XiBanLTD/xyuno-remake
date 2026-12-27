import test from 'node:test';
import assert from 'node:assert/strict';
import { when, declining, orUnmatched, runSegments, select, unmatched, type Segment } from '../../src/api/route-table.js';

interface Context { path: string; log: string[] }
const ctx = (path: string): Context => ({ path, log: [] });

test('the first matching route wins and later routes are not evaluated', async () => {
    const segments: Segment<Context>[] = [{ name: 'a', routes: [
        when(c => { c.log.push('p1'); return c.path === '/x'; }, () => 'first'),
        when(c => { c.log.push('p2'); return true; }, () => 'second'),
    ] }];
    const hit = ctx('/x');
    assert.equal(await runSegments(segments, hit), 'first');
    assert.deepEqual(hit.log, ['p1']);
    const miss = ctx('/y');
    assert.equal(await runSegments(segments, miss), 'second');
    assert.deepEqual(miss.log, ['p1', 'p2']);
});

test('a handler that returns unmatched passes the request on, and undefined is a result unless wrapped', async () => {
    const segments: Segment<Context>[] = [{ name: 'a', routes: [
        when(() => true, () => unmatched),
        when(() => true, c => c.path === '/declined' ? undefined : 'kept'),
    ] }, { name: 'b', routes: [
        when(() => true, declining(() => undefined)),
        when(() => true, () => 'last'),
    ] }];
    assert.equal(await runSegments(segments, ctx('/declined')), undefined);
    assert.equal(await runSegments(segments, ctx('/other')), 'kept');
    assert.equal(orUnmatched(undefined), unmatched);
    assert.equal(orUnmatched(null), null);
    assert.equal(await runSegments([segments[1]], ctx('/')), 'last');
});

test('a gate runs once on reaching its segment and never for a request handled earlier', async () => {
    const segments: Segment<Context>[] = [
        { name: 'early', routes: [when(c => c.path === '/early', () => 'early')] },
        { name: 'gated', gate: c => { c.log.push('gate'); if (c.path === '/denied') throw new Error('denied'); }, routes: [
            when(() => false, () => 'never'),
            when(() => true, c => { c.log.push('handler'); return 'late'; }),
        ] },
    ];
    const early = ctx('/early');
    assert.equal(await runSegments(segments, early), 'early');
    assert.deepEqual(early.log, []);
    const late = ctx('/late');
    assert.equal(await runSegments(segments, late), 'late');
    assert.deepEqual(late.log, ['gate', 'handler']);
    const denied = ctx('/denied');
    await assert.rejects(runSegments(segments, denied), /denied/);
    assert.deepEqual(denied.log, ['gate']);
});

test('a table nobody handles reports unmatched', async () => {
    assert.equal(await runSegments([{ name: 'a', routes: [when(() => false, () => 'no')] }], ctx('/')), unmatched);
});

test('select returns the handler result of the first match synchronously, or unmatched', () => {
    const routes = [when((c: Context) => c.path === '/a', () => 'a'), when((c: Context) => c.path.startsWith('/'), () => 'any')];
    assert.equal(select(routes, ctx('/a')), 'a');
    assert.equal(select(routes, ctx('/b')), 'any');
    assert.equal(select(routes, ctx('b')), unmatched);
});
