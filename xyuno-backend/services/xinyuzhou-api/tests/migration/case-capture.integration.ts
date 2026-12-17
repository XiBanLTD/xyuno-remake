import assert from 'node:assert/strict';
import test from 'node:test';
import {CaseDelivery} from '../../src/business/case-delivery/service.ts';
import {CaseArchiveConflict} from '../../src/shared/case-archive.ts';
import {localCaseDatabase} from '../helpers/case-split-postgres.ts';
import {Database} from '../../src/data/database.ts';
import {migrateComponent} from '../../src/data/migrations/runner.ts';
import {archiveOperation} from '../../src/data/case-delivery/context.ts';
import {PgCaseDelivery} from '../../src/data/case-delivery/repository.ts';
import {PgAssetRepository} from '../../src/data/repositories/assets.ts';

test('case evidence, generation and GC share source commits; the archive grants no user access',async () => {
    const cluster=await localCaseDatabase();
    const db=new Database(cluster.config);
    try {
        await db.migrate();
        await db.transaction(c=>migrateComponent(c,'product',db.schema));
        const delivery=new PgCaseDelivery(db);
        await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('reporter','r','1'),('owner','t','2')");
        await db.query("UPDATE case_archive_settings SET enabled=true");
        const rollback=archiveOperation.run(()=> 'discard',()=>db.transaction(async c=>{
            await c.query("INSERT INTO product_creators(id,account_id,status,statement) VALUES('c','owner','pending','discard')");
            throw Error('roll back');
        }));
        await assert.rejects(rollback,/roll back/);
        assert.deepEqual(await delivery.pending('discard'),[]);
        await archiveOperation.run(()=> 'initial',()=>db.transaction(async c=>{
            await c.query("INSERT INTO product_creators(id,account_id,status,statement) VALUES('c','owner','pending','first')");
            await c.query("INSERT INTO product_posts(id,account_id,text) VALUES('p','owner','reported content')");
            await c.query("INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES('r','reporter','post','p','owner','original reason')");
            await c.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES('image','owner','images/frozen','ready',4,4,32)");
            await c.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES('image','owner','publication','rev')");
            await c.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES('rev','owner','w','pub',1,'{\"name\":\"archived\"}','public')");
        }));
        const events=await delivery.pending('initial');
        assert.equal(events.length,3);
        const report=events.find(e=>e.domain==='report')!;
        assert.equal(report.tenant_id,'t');
        assert.equal(report.evidence.target_evidence.text,'reported content');
        assert.match(report.evidence.target_evidence.text_sha256,/^[a-f0-9]{64}$/);
        assert.equal(events.find(e=>e.domain==='review')?.evidence.assets[0].object_key,'images/frozen');
        await archiveOperation.run(()=> 'change',()=>db.transaction(async c=>{
            await c.query("UPDATE product_posts SET text='amended' WHERE id='p'");
            await c.query("UPDATE product_reports SET status='resolved' WHERE id='r'");
            await c.query("UPDATE product_creators SET status='rejected' WHERE id='c'");
            await c.query("UPDATE product_creators SET status='pending',statement='second',updated_at=now() WHERE id='c'");
            await c.query("UPDATE product_reviews SET status='cancelled' WHERE id='rev'");
            await c.query("DELETE FROM asset_references WHERE resource_id='rev'");
        }));
        const changed=await delivery.pending('change');
        assert.deepEqual(changed.find(e=>e.domain==='report')?.evidence,report.evidence);
        const creator=changed.filter(e=>e.domain==='creator');
        assert.equal(creator[0].attempt_id,'c');
        assert.notEqual(creator[1].attempt_id,'c');
        assert.equal(creator[1].evidence.statement,'second');
        const assets=new PgAssetRepository(db);
        assert.deepEqual((await assets.readable('image','owner')).rows,[]);
        assert.equal((await assets.count('owner')).rows[0].n,0);
        await assets.deleting('image');
        await db.query("UPDATE assets SET updated_at=now()-interval '1 hour' WHERE id='image'");
        assert.deepEqual((await assets.collectionCandidates()).rows,[]);
        assert.equal((await assets.status('image')).rows[0].status,'ready');
        await archiveOperation.run(()=> 'erase',()=>db.transaction(c=>c.query("UPDATE product_posts SET status='deleted',text='' WHERE id='p'")));
        const [erased]=await delivery.pending('erase');
        assert.equal(erased.outcome.evidence_redacted,true);
        assert.deepEqual(erased.evidence.target_evidence,{text_sha256:report.evidence.target_evidence.text_sha256,redacted:true});
        const earlier=(await delivery.pending('initial')).find(row=>row.domain==='report')!;
        assert.deepEqual(earlier.evidence.target_evidence,erased.evidence.target_evidence);
        assert.equal(earlier.evidence.reason,'original reason');
        const claimed = await delivery.claimForConfirmation(events[0].version);
        assert.ok(claimed);
        assert.equal(await delivery.acknowledge(claimed.event.version, claimed.generation),true);
        assert.equal((await delivery.pending('initial')).length,2);
        const delayed=(await delivery.pending('initial'))[0].version;
        const sent:string[]=[];
        const relay=new CaseDelivery(delivery,async event=>{
            sent.push(event.version);
            if (event.version===delayed) throw new CaseArchiveConflict('mismatch');
        });
        await assert.rejects(relay.resume(),AggregateError);
        assert.ok(sent.length>1);
        const pending=(await db.query("SELECT version,retry_after='infinity' AS blocked FROM case_archive_outbox WHERE acknowledged_at IS NULL ORDER BY version")).rows;
        assert.ok(pending.find(e=>e.version===delayed)?.blocked);
        assert.ok(pending.length<sent.length);
        assert.ok(!(await delivery.claim()).some(({event})=>event.version===delayed));
    } finally {
        await db.close();
        await cluster.close();
    }
});
