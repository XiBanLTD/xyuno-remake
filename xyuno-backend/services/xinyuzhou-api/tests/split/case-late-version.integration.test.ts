import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgCaseStore} from '../../src/data/cases/repository.js';
import {assertCaseSchema,migrateCaseSchema,checkCaseRollback} from '../../src/data/cases/migrations.js';
import {CaseService} from '../../src/business/cases/service.js';
import {caseCommandOperation,type CaseArchiveEvent} from '../../src/shared/case-archive.js';

test('late versions preserve the current round and committed human conclusion',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
 t.after(async()=>{await db.close();await pg.close();});
 await migrateCaseSchema(db);
 const service=new CaseService(new PgCaseStore(db),async()=>[]);
    const event:CaseArchiveEvent={
        domain:'creator',case_id:'application',attempt_id:'application',version:'3',event_id:'case:3',
        tenant_id:'shop',account_id:'a',status:'rejected',submitted_at:'2026-11-01T00:00:00Z',recorded_at:'2026-11-02T00:00:00Z',
        evidence:{id:'application',statement:'draft one'},outcome:{status:'rejected'}
    };
    await Promise.all([service.receive(event),service.receive(event)]);
    await assert.rejects(service.receive({...event,evidence:{statement:'replacement'}}),{code:'archive_event_conflict'});
    const next={...event,event_id:'case:4',version:'4',attempt_id:'application:4',status:'pending',
        evidence:{id:'application',statement:'draft two'},outcome:{status:'pending'}};
    await service.receive(next);
    await service.receive({...event,event_id:'case:1',version:'1',status:'pending',outcome:{status:'pending'}});
    const store=new PgCaseStore(db);
    assert.equal((await store.current('creator','application','shop'))?.attempt_id,'application:4');
    assert.equal((await store.list('creator','shop','','rejected',10)).length,0);
    assert.equal(await store.current('creator','application','other'),undefined);
    assert.deepEqual((await store.history('creator','application','shop','',10)).map(x=>x.evidence.statement),['draft one','draft two']);
    await service.receive({...next,event_id:'case:20',version:'20',status:'rejected',outcome:{status:'rejected',reviewed_by:'human',reason:'manual final'}});
    await service.receive({...next,event_id:'case:19',version:'19',status:'pending',outcome:{status:'pending',ai_suggestion:'approved'}});
    await service.receive(next);
    const final=await store.current('creator','application','shop');
    assert.equal(final?.status,'rejected');
    assert.equal(final?.outcome.reviewed_by,'human');
    assert.equal(final?.outcome.reason,'manual final');
    assert.equal(final?.evidence.statement,'draft two');
});
