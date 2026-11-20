import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID,createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Database} from '../src/data/database.ts';
import {stageCaseArchives} from '../src/data/case-delivery/backfill.ts';
import {PgCaseDelivery} from '../src/data/case-delivery/repository.ts';
import {CaseDelivery} from '../src/business/case-delivery/service.ts';
import {caseHttp} from '../src/infrastructure/case-delivery/http.ts';
import {migrateCaseSchema} from '../src/data/cases/migrations.ts';
import {createBusinessAdmin} from '../src/runtime/business-admin.ts';
import {imageIds} from '../src/business/assets/images.ts';
import {localCaseDatabase} from '../tests/helpers/case-split-postgres.ts';
import {restoreCaseSource} from './case-split-source.ts';

export async function verifyCaseHistory(config:Awaited<ReturnType<typeof localCaseDatabase>>['config']) {
  const target=await localCaseDatabase();
  const live=new Database(config,'webapp2'),archive=new Database(target.config,'public');
  const token=randomUUID();
  let admin:ReturnType<typeof createBusinessAdmin>|undefined,listener:ReturnType<NonNullable<typeof admin>['caseListener']>|undefined;
  try {
    await Promise.all([migrateCaseSchema(archive),migrateCaseSchema(archive)]);
    admin=createBusinessAdmin(target.config,'http://127.0.0.1:1',undefined,undefined,token);
    await admin.ready;
    listener=admin.caseListener(token); listener.listen(0,'127.0.0.1'); await once(listener,'listening');
    const address=listener.address(); assert.ok(address && typeof address==='object');
    const repo=new PgCaseDelivery(live);
    const events=new CaseDelivery(repo,caseHttp({origin:'http://127.0.0.1:'+address.port,token}));
    const sideEffects=async()=> (await live.query(`SELECT
      (SELECT count(*)::text FROM billing.entries) ledger,
      (SELECT COALESCE(sum(balance),0)::text FROM billing.wallets) balance,
      (SELECT count(*)::text FROM product_events) notifications,
      (SELECT count(*)::text FROM product_operations) audits,
      (SELECT count(*)::text FROM product_admin_requests) requests`)).rows[0];
    const before=await sideEffects();
    const {staged}=await stageCaseArchives(live);
    const count=Object.values(staged).reduce((a,b)=>a+b,0);
    for(let batch=0;batch<Math.ceil(count/8);batch++) await events.resume();
    assert.equal((await live.query('SELECT count(*)::int n FROM case_archive_outbox WHERE acknowledged_at IS NULL')).rows[0].n,0);
    const projection=async(db:Database,business:boolean)=> (await db.query(business?
      'SELECT domain,case_id,attempt_id,tenant_id,account_id,status,evidence,outcome FROM business_archive.case_files ORDER BY 1,2,3':
      'SELECT s.domain,s.case_id,s.attempt_id,s.tenant_id,s.account_id,o.status,s.evidence,o.outcome FROM case_archive_submissions s JOIN case_archive_outbox o USING(domain,case_id,attempt_id) ORDER BY 1,2,3')).rows;
    const clientRows=await projection(live,false),businessRows=await projection(archive,true);
    assert.equal(clientRows.length,count);assert.deepEqual(businessRows,clientRows);
    const missing={reviewMediaReferences:0,reviewsWithUnavailableMedia:0,creatorCurrentRowOnly:0,reportWithoutOriginalTarget:0};
    for(const row of businessRows){
      const evidence=row.evidence;
      assert.equal(evidence.historical_source,'legacy_row');
      if(row.domain==='review'){
        assert.ok(!('age_rating' in evidence));const retained=new Set(evidence.assets.map((a:{id:string})=>a.id));
        const missingCount=imageIds(evidence.snapshot?.content).filter(id=>!retained.has(id)).length;
        missing.reviewMediaReferences+=missingCount;if(missingCount)missing.reviewsWithUnavailableMedia++;
      }
      if(row.domain==='creator'){assert.equal(row.attempt_id,row.case_id);missing.creatorCurrentRowOnly++;}
      if(row.domain==='report'){assert.ok(!('target_evidence'in evidence));missing.reportWithoutOriginalTarget++;}
      if(row.domain==='withdrawal')assert.equal(typeof evidence.amount,'string');
    }
    assert.deepEqual(await stageCaseArchives(live),{alreadyEnabled:true,staged:{}});
    await events.resume();
    assert.deepEqual(await projection(archive,true),businessRows);
    assert.deepEqual(await sideEffects(),before);
    assert.equal((await archive.query('SELECT count(*)::int n FROM business_archive.received_events')).rows[0].n,count);
    return {staged,total:count,missing,digest:createHash('sha256').update(JSON.stringify(businessRows)).digest('hex'),
      rerun:'same records and evidence',sourceLedgerEventsAndAudits:'unchanged',unacknowledged:0};
  } finally {
    if(listener?.listening){listener.close();listener.closeAllConnections();await once(listener,'close');}
    await admin?.close();await live.close();await archive.close();await target.close();
  }
}

if(import.meta.main){
  const source=await restoreCaseSource();
  try{
    const result=await verifyCaseHistory(source.config);
    writeFileSync(fileURLToPath(new URL('../../../docs/records/case-split-20261119/history.json',import.meta.url)),JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
  }finally{await source.close();}
}
