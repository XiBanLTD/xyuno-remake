import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgIngestSettingsStore} from '../../src/data/ingest/ingest-settings.js';
import {IngestSettingsService} from '../../src/business/ingest/ingest-settings.js';
import {registerIngestSettings} from '../../src/api/ingest/ingest-settings.js';
import {caseListener} from '../../src/api/cases/archive-listener.js';

const root={id:'operator-root',role:'superadmin'},dealer={id:'tenant-a',role:'dealer'};
test('data-access settings: superadmin only, 1–1440 minutes, revision CAS with history, read by the Client worker',async t=>{
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    const service=new IngestSettingsService(new PgIngestSettingsStore(db));
    const initial=await service.read(root);
    assert.deepEqual([initial.stats_interval_minutes,initial.revision,initial.updated_by],[15,0,null]);
    await assert.rejects(service.read(dealer),{code:'permission_denied'});
    await assert.rejects(service.change(dealer,{stats_interval_minutes:30,revision:0}),{code:'permission_denied'});
    for(const minutes of [0,1441,1.5,'30',null])
        await assert.rejects(service.change(root,{stats_interval_minutes:minutes,revision:0}),{code:'invalid_interval'},String(minutes));
    await assert.rejects(service.change(root,{stats_interval_minutes:30}),{code:'revision_required'});
    await assert.rejects(service.change(root,{stats_interval_minutes:30,revision:0,extra:1}),{code:'invalid_field'});
    const saved=await service.change(root,{stats_interval_minutes:30,revision:0});
    assert.deepEqual([saved.stats_interval_minutes,saved.revision,saved.updated_by],[30,1,'operator-root']);
    await assert.rejects(service.change(root,{stats_interval_minutes:45,revision:0}),{code:'revision_conflict'});
    assert.equal((await service.read(root)).stats_interval_minutes,30);
    // Two concurrent saves from the same revision: exactly one wins.
    const results=await Promise.allSettled([1,1440].map(m=>service.change(root,{stats_interval_minutes:m,revision:1})));
    assert.deepEqual(results.map(r=>r.status).sort(),['fulfilled','rejected']);
    const {rows:history}=await db.query('SELECT revision,stats_interval_minutes,actor_id FROM business_archive.ingest_settings_revisions ORDER BY revision');
    assert.equal(history.length,2);assert.deepEqual(history[0],{revision:1,stats_interval_minutes:30,actor_id:'operator-root'});

    const token='t'.repeat(32);
    const server=caseListener(token,async()=>{},app=>registerIngestSettings(app,service,async()=>{}));
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
    const get=async(auth=true)=>{const res=await fetch('http://127.0.0.1:'+(server.address() as {port:number}).port+'/internal/v1/ingest/settings',
        {headers:auth?{authorization:'Bearer '+token}:{}});return {status:res.status,body:await res.json() as {data:Record<string,unknown>}};};
    assert.equal((await get(false)).status,401);
    const current=await service.read(root),worker=(await get()).body.data;
    assert.deepEqual(worker,{revision:current.revision,stats_interval_minutes:current.stats_interval_minutes,batch_items:500});
    assert.ok(!('updated_by' in worker),'the worker does not see operator identities');
});
