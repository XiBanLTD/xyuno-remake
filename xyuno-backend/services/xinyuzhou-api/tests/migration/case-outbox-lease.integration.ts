import assert from 'node:assert/strict';
import test from 'node:test';
import {CaseDelivery} from '../../src/business/case-delivery/service.ts';
import {PgCaseDelivery} from '../../src/data/case-delivery/repository.ts';
import {Database} from '../../src/data/database.ts';
import {componentMigrations} from '../../src/data/migrations/manifest.ts';
import {applyMigrations} from '../../src/data/migrations/runner.ts';
import {CaseArchiveConflict} from '../../src/shared/case-archive.ts';
import {localCaseDatabase} from '../helpers/case-split-postgres.ts';

test('an expired review outbox lease is reclaimed and only its current generation can record the result', async t => {
    const cluster = await localCaseDatabase();
    const db = new Database(cluster.config);
    const recoveryDb = new Database(cluster.config);
    t.after(async () => {
        await Promise.all([db.close(), recoveryDb.close()]);
        await cluster.close();
    });
    await db.migrate();
    const migrations = componentMigrations('product', db.schema);
    await db.transaction(client => applyMigrations(client, db.schema, migrations.filter(step => step.version <= 11)));
    await db.query(`INSERT INTO case_archive_submissions VALUES ('review','review-1','attempt-1','tenant-1','account-1',now(),'{}');
        INSERT INTO case_archive_outbox(domain,case_id,attempt_id,operation,status,outcome)
            VALUES ('review','review-1','attempt-1','request-1','pending','{}');`);
    await db.transaction(client => applyMigrations(client, db.schema, migrations));

    const firstWorker = new PgCaseDelivery(db);
    const nextWorker = new PgCaseDelivery(recoveryDb);
    const abandonedDb = new Database(cluster.config);
    const [first] = await new PgCaseDelivery(abandonedDb).claim().finally(() => abandonedDb.close());
    assert.equal(first.generation, '1');
    assert.deepEqual(await nextWorker.claim(), []);
    const version = first.event.version;
    const expire = () => db.query("UPDATE case_archive_outbox SET retry_after=clock_timestamp()-interval '1 second' WHERE version=$1", [version]);
    await expire();
    assert.equal(await firstWorker.acknowledge(version, first.generation), false);
    assert.equal(await firstWorker.block(version, first.generation), false);

    const claimed = (await Promise.all([firstWorker.claim(), nextWorker.claim()])).flat();
    assert.equal(claimed.length, 1);
    const [stalled] = claimed;
    assert.equal(stalled.generation, '2');
    assert.deepEqual(stalled.event, first.event);
    assert.equal(await firstWorker.block(version, first.generation), false);
    assert.equal(await firstWorker.acknowledge(version, first.generation), false);

    await expire();
    let rejectOld!: (error: Error) => void;
    let oldStarted!: () => void;
    const started = new Promise<void>(resolve => { oldStarted = resolve; });
    const oldRelay = new CaseDelivery(firstWorker, event => new Promise((_, reject) => {
        rejectOld = reject;
        oldStarted();
        assert.deepEqual(event, first.event);
    }));
    const oldRun = oldRelay.resume();
    await started;
    await expire();
    await new CaseDelivery(nextWorker, async event => {
        assert.deepEqual(event, first.event);
    }).resume();
    rejectOld(new CaseArchiveConflict('late conflict'));
    await assert.rejects(oldRun, AggregateError);
    assert.equal(await firstWorker.acknowledge(version, stalled.generation), false);
    assert.deepEqual((await db.query(`SELECT lease_generation::text, acknowledged_at IS NOT NULL AS acknowledged,
        retry_after='infinity' AS blocked FROM case_archive_outbox WHERE version=$1`, [version])).rows,
    [{lease_generation: '4', acknowledged: true, blocked: false}]);
    assert.deepEqual(await nextWorker.claim(), []);
    assert.deepEqual(await nextWorker.pending('request-1'), []);
});
test('claim takes at most the requested number of events in version order and defaults to 8', async t => {
    const cluster = await localCaseDatabase();
    const db = new Database(cluster.config);
    t.after(async () => {
        await db.close();
        await cluster.close();
    });
    await db.migrate();
    await db.transaction(client => applyMigrations(client, db.schema, componentMigrations('product', db.schema)));
    for (let index = 1; index <= 10; index++) {
        await db.query(`INSERT INTO case_archive_submissions VALUES ('review',$1,$2,'tenant-1','account-1',now(),'{}')`, [`review-${index}`, `attempt-${index}`]);
        await db.query(`INSERT INTO case_archive_outbox(domain,case_id,attempt_id,operation,status,outcome) VALUES ('review',$1,$2,$3,'pending','{}')`,
            [`review-${index}`, `attempt-${index}`, `request-${index}`]);
    }
    const delivery = new PgCaseDelivery(db);
    const small = await delivery.claim(3);
    assert.equal(small.length, 3);
    const versions = small.map(({event}) => BigInt(event.version));
    assert.deepEqual(versions, [...versions].sort((a, b) => a < b ? -1 : a > b ? 1 : 0));
    const rest = await delivery.claim();
    assert.equal(rest.length, 7);
    assert.equal((await delivery.claim()).length, 0);
    await db.query(`UPDATE case_archive_outbox SET retry_after=clock_timestamp()-interval '1 second'`);
    assert.equal((await delivery.claim()).length, 8);
});
