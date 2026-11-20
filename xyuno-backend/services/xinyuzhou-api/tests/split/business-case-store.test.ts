import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {PgCaseStore} from '../../src/data/cases/repository.js';
import {assertCaseSchema,migrateCaseSchema,checkCaseRollback} from '../../src/data/cases/migrations.js';
import {CaseService} from '../../src/business/cases/service.js';
import {caseCommandOperation,type CaseArchiveEvent} from '../../src/shared/case-archive.js';

test('Business archive keeps distinct rounds, immutable material, receipt ordering and the committed Client decision',async(t)=>{
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await assert.rejects(assertCaseSchema(db));
    await Promise.all([migrateCaseSchema(db),migrateCaseSchema(db)]);
    await assertCaseSchema(db);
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
    // The current creator round is now protected by its work order. Exercise the
    // shared legacy command recovery on a participation, which still uses it.
    const approvalRound={...next,domain:'participation' as const,event_id:'participation:4'};
    await service.receive(approvalRound);
    const req={actor:{id:'operator',role:'dealer',tenant_id:'shop'},method:'POST',path:'/admin/v1/product/participations/application/decision',
        requestId:'accept-one',body:{status:'approved'},query:{}};
    const gone=new Error('socket closed'), apply={
        lookup:async()=>({found:false} as const),
        execute:async()=>{throw gone;}, definite:()=>false};
    await assert.rejects(service.decide('participation','application',req,apply),gone);
    await assert.rejects(service.decide('participation','application',{...req,requestId:'other-key',body:{status:'rejected'}},apply),{code:'case_decision_pending'});
    await assert.rejects(checkCaseRollback(db),/Rollback blocked/);
    // A different admin command using the same actor and key can also change this case.
    // Only the receipt for the exact instruction may complete our intent.
    await service.receive({...approvalRound,event_id:'case:5',version:'5',status:'pending',
        operation:caseCommandOperation(req.actor,req.requestId,req.method,req.path,{status:'rejected'}),
        outcome:{status:'pending'}});
    await assert.rejects(checkCaseRollback(db),/Rollback blocked/);
    await service.receive({...approvalRound,event_id:'case:6',version:'6',status:'approved',
        operation:caseCommandOperation(req.actor,req.requestId,req.method,req.path,req.body),outcome:{status:'approved',reviewed_by:'operator'}});
    assert.deepEqual(await checkCaseRollback(db),{pending:0});
    const confirmed=await db.query("SELECT state FROM business_archive.case_decisions");
    assert.deepEqual(confirmed.rows,[{state:'applied'}]);
    const value={id:'application',status:'approved'};
    const lookup=async()=>({found:true,result:value} as const);
    assert.deepEqual(await service.decide('participation','application',req,{...apply,lookup}),value);
    const claimed={...approvalRound,case_id:'recover',attempt_id:'recover',version:'21',event_id:'recovery:21'};
    await service.receive(claimed);
    const uncertain={...req,path:'/admin/v1/product/participations/recover/decision',requestId:'recovery-key'};
    await assert.rejects(service.decide('participation','recover',uncertain,apply),gone);
    await assert.rejects(service.decide('participation','recover',{...uncertain,path:uncertain.path+'/'},apply),gone);
    const conflict=Object.assign(new Error('key spent'),{code:'idempotency_conflict'});
    const spent={...apply,lookup:async()=>{throw conflict},keyConflict:(e:unknown)=>e===conflict};
    await assert.rejects(service.decide('participation','recover',{...uncertain,body:{status:'rejected'}},spent),conflict);
    await assert.rejects(checkCaseRollback(db),/Rollback blocked/);
    await assert.rejects(service.decide('participation','recover',{...uncertain,path:uncertain.path+'/'},spent),conflict);
    assert.deepEqual(await checkCaseRollback(db),{pending:0});
    const text='original comment', hash=createHash('sha256').update(text).digest('hex');
    const original: CaseArchiveEvent={...event,domain:'report',case_id:'report-id',attempt_id:'report-id',event_id:'report:7',
        version:'7',status:'open',evidence:{target_type:'comment',target_evidence:{text,text_sha256:hash}},outcome:{status:'open'}};
    const erased={...original,evidence:{target_type:'comment',target_evidence:{text_sha256:hash,redacted:true}}};
    await service.receive(original);
    await service.receive(erased); // retry of the original event after erasure on C
    await service.receive({...erased,version:'8',event_id:'report:8',outcome:{status:'open',evidence_redacted:true}});
    await service.receive(original); // stale cleartext transport after the new event
    assert.deepEqual((await store.current('report','report-id','shop'))?.evidence,erased.evidence);
    await assert.rejects(service.receive({...original,evidence:{target_evidence:{text:'forged',text_sha256:hash}}}),
        {code:'invalid_case_event'});
    await db.query("UPDATE business_archive.migrations SET checksum='altered' WHERE version=1");
    await assert.rejects(assertCaseSchema(db),/checksum/);
    await assert.rejects(migrateCaseSchema(db),/checksum/);
});
