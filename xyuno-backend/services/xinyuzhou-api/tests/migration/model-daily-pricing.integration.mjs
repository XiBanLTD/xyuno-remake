import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';

test('daily historical pricing uses tenant scoped snapshots and rejects unsupported versions',async t=>{
    const {db,call}=await endpointFixture(t,'statistics',{createTestDatabase:process.env.XYUNO_PILOT_LOCAL_PG==='1'?localPilotDatabase:undefined});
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

});
