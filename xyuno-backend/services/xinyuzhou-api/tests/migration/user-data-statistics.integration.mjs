import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ClientReporting } from '../../src/business/ingest/client-reporting.js';
import { PgClientReportingStore } from '../../src/data/ingest/client-reporting.js';
import { HttpClientReporting } from '../../src/infrastructure/ingest/client-reporting.js';
import { test } from 'node:test';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';

test('statistics HTTP reads tenant-scoped request usage, retained bytes and stable rankings',async t=>{
    const {db,call,archivePeer}=await endpointFixture(t,'statistics',{createTestDatabase:process.env.XYUNO_PILOT_LOCAL_PG==='1'?localPilotDatabase:undefined});
    const prefix='/admin/v1/product',admin=(path,extra={})=>call('GET',prefix+path,undefined,{actor:'dealer',...extra});
    await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES
        ('sa','tenant-a','alpha'),('sb','tenant-a','beta'),('other','tenant-b','alpha');
        INSERT INTO personal_works(id,account_id,name,kind,content) VALUES ('w','sa','你好😀','story','{"body":"猫"}');
        INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES ('file','sa','ready-file','ready',1,1,321),
          ('file2','sa','pending-file','pending',1,1,101),('file3','other','private','ready',1,1,99999);
        INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES ('conv','sa','会话','story','{}');
        INSERT INTO messages(id,conversation_id,seq,role,content,active) VALUES ('msg','conv',1,'user','你好😀',false);
        INSERT INTO endpoint_statistics_billing.wallets(tenant_id,user_id) VALUES
           ('tenant-a','alpha'),('tenant-a','beta'),('tenant-a','unmapped'),('tenant-b','alpha');
        INSERT INTO endpoint_statistics_billing.executions(tenant_id,user_id,request_id,fingerprint,model,price,purpose,status,usage,created_at)
        VALUES ('tenant-a','alpha','r','1','m','{}','user','settled','{"prompt_tokens":100,"completion_tokens":20,"cached_tokens":60,"total_tokens":120}','2026-01-01T16:00Z'),
          ('tenant-a','alpha','aux','2','m','{}','summary','released','{"prompt_tokens":0,"completion_tokens":0}','2026-01-02T15:59Z'),
          ('tenant-a','beta','r','3','m','{}','user','reserved',NULL,'2026-01-02T07:00Z'),
          ('tenant-a','unmapped','r','4','m','{}','user','pending_usage','{"prompt_tokens":8}','2026-01-02T07:00Z'),
          ('tenant-b','alpha','r','5','m','{}','user','settled','{"prompt_tokens":200,"completion_tokens":5}','2026-01-02T07:00Z'),
          ('tenant-a','alpha','tomorrow','6','m','{}','user','settled',NULL,'2026-01-02T16:00Z');`);
    const window='date_from=2026-01-02&date_to=2026-01-02';
    const overview=()=>admin('/data-statistics/overview?'+window);
    const stats=await overview();
    assert.deepEqual([stats.model.request_count,stats.model.user_count,stats.model.complete_count,stats.model.partial_count,stats.model.missing_count],['4','3','2','1','1']);
    assert.deepEqual([stats.model.total_tokens,stats.model.tokens_per_user,stats.model.tokens_per_request,stats.model.coverage_pct],['120','40.00','60.00','50.00']);
    assert.equal(stats.trend[0].day,'2026-01-02');
    assert.equal(stats.by_purpose.find(x=>x.key==='summary').total_tokens,'0');
    assert.equal(stats.content.asset_bytes,'321');
    assert.equal(stats.content.pending_asset_count,'1');
    assert.equal(stats.content.categories.find(x=>x.category==='personal_works').structured_bytes,String(Buffer.byteLength('你好😀{"body": "猫"}')));
    assert.equal(stats.content.message_count,'1');
    assert.equal(stats.content.dimensions.find(x=>x.dimension==='user/inactive').item_count,'1');
    const account=await admin('/accounts/sa/data-statistics?'+window);
    assert.equal(account.model.user_count,'1');
    // Split Business reads committed ingest snapshots. Drive the real producer and
    // HTTP transport before reading; Client-only inserts cannot populate that DB.
    const reporting = archivePeer ? new ClientReporting(new PgClientReportingStore(db),new HttpClientReporting(archivePeer),randomUUID()) : null;
    let reportingTime = Date.now();
    const customers = async () => {
        if (reporting) {
            reportingTime += 1441 * 60000;
            await reporting.tick(new Date(reportingTime));
        }
        return (await admin('/accounts')).items;
    };
    const list = await customers();
    assert.deepEqual(Object.fromEntries(list.map(row => [row.id,row.used_data_bytes])), {sa:account.content.total_bytes,sb:'0'});
    assert.equal((await admin('/accounts/sb/data-statistics?'+window)).model.total_tokens,null);
    const partial=await admin('/data-statistics/overview?include=content');
    assert.ok(partial.content && !partial.model);
    const onlyModel=await admin('/model-usage/summary?'+window+'&request_id=r&user_id=alpha');
    assert.equal(onlyModel.model.total_tokens,'120');
    assert.ok(!onlyModel.content);
    assert.equal(onlyModel.daily_pricing.length,1);
    assert.equal(onlyModel.daily_pricing[0].calls,'1');
    assert.equal(onlyModel.daily_pricing[0].model_version,null);
    assert.equal(onlyModel.daily_pricing[0].supplier_cost,null);
    assert.equal(onlyModel.daily_pricing[0].supplier_failure_calls,null);
    assert.equal((await admin('/model-usage/summary?'+window+'&pricing_ref=missing')).daily_pricing.length,0);
    await admin('/model-usage/summary?'+window+'&model_version=1',{status:400});
    await admin('/model-usage?model_version=1',{status:400});
    assert.equal((await admin('/model-usage?pricing_ref=missing')).items.length,0);
    await admin('/accounts/other/data-statistics',{status:404});
    await admin('/data-statistics/overview?tenant_id=tenant-b',{status:403});
    await admin('/model-usage/summary?date_from=2026-01-01&date_to=2026-05-01',{status:400});
    const ranking='/data-statistics/users?'+window+'&limit=1';
    const asc=await admin(ranking+'&sort=total_tokens:asc');
    const desc=await admin(ranking+'&sort=total_tokens:desc');
    assert.ok(Number(asc.items[0].total_tokens) <= Number(desc.items[0].total_tokens));
    await admin(ranking+'&sort=total_tokens:asc&cursor='+desc.next_cursor,{status:400});
    const byTime=await admin(ranking+'&sort=last_request_at:asc');
    assert.ok(byTime.items[0].last_request_at);
    const p1=await admin(ranking);
    assert.equal(p1.items[0].account_id,'sa');
    assert.equal(p1.total,3);
    assert.ok(p1.next_cursor);
    const p2=await admin(ranking+'&cursor='+p1.next_cursor);
    assert.notEqual(p2.items[0].account_id,'sa');
    assert.equal(p2.total,p1.total);
    await admin(ranking+'&model=other&cursor='+p1.next_cursor,{status:400});
    await db.query(`UPDATE endpoint_statistics_billing.executions SET usage='{"prompt_tokens":300,"completion_tokens":100}' WHERE tenant_id='tenant-a' AND user_id='beta'`);
    await admin(ranking+'&cursor='+p1.next_cursor,{status:409});
    await db.query(`INSERT INTO model_providers(id,name,base_url,credential) VALUES('p','Fixture','http://localhost','fixture');
        INSERT INTO model_routes(id,provider_id,upstream_model,context_tokens,output_tokens,output_parameter)
          VALUES('route','p','fixture',2048,10,'max_tokens');
        INSERT INTO provider_executions(account_id,request_id,fingerprint,route_id,configuration_id,reservation,status,observed_usage,response)
          VALUES('sa','r','1','route','test','{}','completed','{"prompt_tokens":101}',NULL),
                ('sb','r','2','route','test','{}','completed','{"completion_tokens":100}','{"usage":{"prompt_tokens":300,"completion_tokens":100}}');`);
    const conflict=await admin('/model-usage/summary?'+window+'&user_id=alpha&request_id=r');
    assert.deepEqual([conflict.model.total_tokens,conflict.model.conflict_count,conflict.model.partial_count],[null,'1','1']);
    await db.query("UPDATE endpoint_statistics_billing.executions SET usage=NULL WHERE tenant_id='tenant-a' AND user_id='beta'");
    const fallback=await admin('/model-usage/summary?'+window+'&user_id=beta');
    assert.deepEqual([fallback.model.total_tokens,fallback.model.response_source_count],['400','1']);
    // Simulate a pre-migration row waiting for an explicit batch. A concurrent
    // newer fact already present must survive a second pass.
    await db.query("DELETE FROM content_measurements WHERE category='personal_works'; UPDATE content_measurement_backfills SET ready=false,after_id=NULL WHERE category='personal_works'");
    assert.ok((await customers()).every(row => row.used_data_bytes === null));
    assert.equal((await admin(ranking)).ready,false);
    assert.equal((await overview()).content.complete,false);
    const fill=()=>db.query('SELECT * FROM backfill_content_measurements(1)');
    assert.equal((await fill()).rows[0].scanned,1);
    assert.equal((await fill()).rows[0].complete,true);
    assert.deepEqual((await fill()).rows,[]);
    assert.equal((await overview()).content.work_count,'1');
    await db.query("UPDATE personal_works SET name='A' WHERE id='w'; DELETE FROM conversations WHERE id='conv'");
    const revised=(await overview()).content;
    assert.equal(revised.message_count,'0');
    assert.equal(revised.conversation_count,'0');
    assert.equal(revised.structured_bytes,String(Buffer.byteLength('A{"body": "猫"}')));
});
