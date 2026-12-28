import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
// PG11: /me/generated-results pages by (decided_at, id). The id is a sha256 and unrelated to time, so the former id cursor
// skipped results approved after the client's last cursor whenever their id was smaller.
const resultId = name => 'gen_' + createHash('sha256').update(name).digest('hex');
const encode = value => 'd.' + Buffer.from(JSON.stringify(value)).toString('base64url');
test('generated results page by decision time and id', async t => {
    assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS, '1');
    const f = await endpointFixture(t, 'generated-results-cursor');
    const alice = (await f.account('alice')).account_id, bob = (await f.account('bob')).account_id;
    let sequence = 0;
    const seed = async (account, name, decidedAt, status = 'approved') => {
        await f.db.query(`INSERT INTO generation_reviews(id,account_id,source_id,source_version,generated_text,status,decided_at)
            VALUES($1,$2,$3,1,$4,$5,$6::timestamptz)`, [resultId(name), account, 'src-' + (++sequence), name, status, decidedAt]);
    };
    const query = (cursor, limit) => '?' + [limit && 'limit=' + limit, cursor && 'cursor=' + encodeURIComponent(cursor)].filter(Boolean).join('&');
    const pull = (cursor, { limit, actor = 'alice', ...expect } = {}) =>
        f.call('GET', '/api/v1/me/generated-results' + query(cursor, limit), undefined, { actor, ...expect });
    const texts = page => page.items.map(item => item.generated_text);
    await t.test('an empty inbox has no cursors', async () => {
        assert.deepEqual(await pull(), { next_cursor: null, end_cursor: null, items: [] });
    });
    await t.test('a result approved later with a smaller id is returned by an incremental pull', async () => {
        const [late, early] = ['a', 'b', 'c', 'd', 'e'].map(name => name + '-incremental').sort((x, y) => resultId(x) < resultId(y) ? -1 : 1).slice(0, 2);
        assert.ok(resultId(late) < resultId(early));
        await seed(alice, early, '2026-12-03T00:00:00.000000Z');
        const first = await pull();
        assert.deepEqual(texts(first), [early]);
        assert.equal(first.next_cursor, null);
        await seed(alice, late, '2026-12-03T00:00:01.000000Z');
        const next = await pull(first.end_cursor);
        assert.deepEqual(texts(next), [late], 'the id order skipped this result');
        assert.deepEqual(texts(await pull(next.end_cursor)), []);
        assert.equal((await pull(next.end_cursor)).end_cursor, null);
        await f.db.query('DELETE FROM generation_reviews WHERE account_id=$1', [alice]);
    });
    await t.test('pages neither repeat nor skip; equal decision times are ordered by id', async () => {
        // The four microsecond times fall in one millisecond, which the Date in the response cannot tell apart.
        const rows = [['first', '2026-12-01T00:00:00.000001Z'], ['second', '2026-12-01T00:00:00.000002Z'], ['third', '2026-12-01T00:00:00.000002Z'],
            ['fourth', '2026-12-01T00:00:00.000003Z'], ['fifth', '2026-12-02T00:00:00.000000Z']];
        for (const [name, time] of [...rows].reverse()) await seed(alice, name, time);
        await seed(alice, 'rejected', '2026-12-01T00:00:00.000000Z', 'rejected');
        await seed(alice, 'pending', null, 'pending');
        await seed(bob, 'bobs', '2026-12-01T00:00:00.000000Z');
        const expected = ['first', ...['second', 'third'].sort((x, y) => resultId(x) < resultId(y) ? -1 : 1), 'fourth', 'fifth'];
        const seen = [];
        let cursor = '', pages = 0;
        do {
            const page = await pull(cursor, { limit: 2 });
            seen.push(...texts(page));
            cursor = page.next_cursor;
            pages++;
        } while (cursor && pages < 10);
        assert.deepEqual(seen, expected);
        assert.equal(pages, 3);
        assert.deepEqual(texts(await pull('', { limit: 1 })), ['first']);
        assert.deepEqual(texts(await pull('', { limit: 100 })), expected);
        assert.deepEqual(texts(await pull('', { actor: 'bob' })), ['bobs'], 'results of other accounts stay hidden');
        assert.deepEqual(texts(await pull('', { actor: 'carol' })), []);
    });
    await t.test('the page query reads the decided_at index', async () => {
        const plan = (await f.db.transaction(async client => {
            await client.query('SET LOCAL enable_seqscan=off');
            return client.query(`EXPLAIN (COSTS OFF) SELECT id FROM generation_reviews WHERE account_id='a' AND status='approved'
                AND ('2026-12-01T00:00:00.000001Z'::timestamptz IS NULL OR (decided_at,id)>('2026-12-01T00:00:00.000001Z'::timestamptz,'x')) ORDER BY decided_at,id LIMIT 101`);
        })).rows.map(row => row['QUERY PLAN']).join('\n');
        assert.match(plan, /generation_reviews_inbox_decided/);
    });
    await t.test('former id cursors and malformed cursors are rejected', async () => {
        const valid = '2026-12-01T00:00:00.000001Z', id = resultId('first');
        for (const cursor of [id, 'gen_abc', 'd.', 'd.!!!', 'x.' + Buffer.from('[]').toString('base64url'), 'd.' + Buffer.from('{}').toString('base64url'),
            encode([valid]), encode([valid, id, 'extra']), encode([valid, 'gen_x']), encode([valid, id.toUpperCase()]), encode([5, id]), encode([valid, 5]),
            encode(['2026-02-31T00:00:00.000001Z', id]), encode(['2026-12-01 00:00:00+00', id]), encode(['2026-12-01T00:00:00.001Z', id]),
            encode(['0000-01-01T00:00:00.000000Z', id]), encode(['2026-13-01T00:00:00.000001Z', id]), encode(['2026-12-01T24:00:00.000001Z', id])])
            await pull(cursor, { status: 400, code: 'invalid_pagination' });
        await pull('x'.repeat(161), { status: 400, code: 'invalid_pagination' });
    });
});
