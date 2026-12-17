import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { migrateCaseSchema } from '../../src/data/cases/migrations.js';
import { PgLateAuditLinks } from '../../src/data/security-audit/late-links.js';
import { PgAuditStore } from '../../src/data/security-audit/repository.js';
import { normalizeAuditRecord } from '../../src/business/security-audit/service.js';
import { LateAuditLinks } from '../../src/business/security-audit/late-links.js';
import { auditAccountBindings } from '../../src/runtime/security-audit-late-links.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('stored historical audit record links after its provider window has closed',async t=>{
 const postgres=temporaryPostgres(), db=new Database(postgres.config,'public');
 t.after(async()=>{await db.close();postgres.close();});
 await migrateCaseSchema(db);
 const store=new PgLateAuditLinks(db);
 const catalog=new PgAuditStore(db);
 await db.query("UPDATE business_archive.security_audit_settings SET watermark=now()-interval '1 hour',start_at=now()-interval '20 days'");
 const watermark=(await catalog.read()).watermark;
 const old="now()-interval '14 days'";
 const insert=async(id,supplier,provider='aliyun_green',bailian='request-a',tenant=null)=>db.query(`
   INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,bailian_request_id,
     provider_account_id,request_time,risk_level,raw,tenant_id)
   VALUES($1,$1,'query_security_check_pro',$2,$3,${old},'high',
     jsonb_build_object('source','provider_history','provider',$4::text,'provider_region','cn-shanghai','provider_request_id',$1::text),$5)`,
   [id,bailian,supplier,provider,tenant]);
 await insert('late','aliyun-a');
 await insert('other-supplier','aliyun-b');
 await insert('other-provider','aliyun-a','another-provider');
 await insert('already-tenant','aliyun-a','aliyun_green','request-a','tenant-b');
 await insert('ambiguous','aliyun-a','aliyun_green','ambiguous-request');
 const received=[];
 let resolved=false;
 const read=async ids=>{
   received.push(ids.sort());
   return resolved?[{bailian_request_id:'request-a',account_id:'user-a',tenant_id:'tenant-a',card_id:'card-a',
     conversation_id:'conversation-a',evidence:{source:'provider_executions.supplier_request_id',procurement_account_id:'qwen-a'}}]:[];
 };
 const service=new LateAuditLinks(store,read,auditAccountBindings('{"aliyun-a":"qwen-a","aliyun-b":"qwen-b"}'));
 await service.tick();
 assert.deepEqual(received,[['ambiguous-request','request-a']]);
 await service.tick();
 assert.equal(received.length,1,'Only due records should be retried');
 await db.query("UPDATE business_archive.late_audit_links SET retry_at=now()-interval '1 second'");
 resolved=true;
 await service.tick();
 const tenantA={superadmin:false,tenant_id:'tenant-a'}, tenantB={superadmin:false,tenant_id:'tenant-b'};
 const linked=await catalog.detail(tenantA,'late');
 assert.deepEqual([linked.tenant_id,linked.account_id,linked.card_id,linked.conversation_id,linked.risk_level],
   ['tenant-a','user-a','card-a','conversation-a','high']);
 assert.equal(await catalog.detail(tenantB,'late'),undefined);
 assert.equal(await catalog.detail(tenantA,'other-supplier'),undefined);
 assert.equal(await catalog.detail(tenantA,'other-provider'),undefined);
 assert.equal(await catalog.detail(tenantA,'ambiguous'),undefined);
 assert.equal((await catalog.detail(tenantB,'already-tenant')).account_id,null);
 assert.equal((await catalog.read()).watermark,watermark);
 const lease=await catalog.claim(true);
 assert.ok(lease);
 const replay=normalizeAuditRecord({RequestId:'late',ServiceCode:'query_security_check_pro',
   RequestTime:new Date(Date.now()-14*86400000).toISOString(),BailianRequestId:'request-a',AccountId:'aliyun-a',
   RiskLevel:'high'},{provider:'aliyun_green',region:'cn-shanghai'});
 await catalog.finish(lease,[{...replay,id:'late',account_id:'user-b',tenant_id:'tenant-b'}],false);
 assert.equal((await catalog.detail(tenantA,'late')).account_id,'user-a');
 assert.equal(await catalog.detail(tenantB,'late'),undefined);

 const {rows:[count]}=await db.query(`SELECT count(*)::int AS n FROM business_archive.security_audit_records`);
 assert.equal(count.n,5,'association updates an existing record');
 await service.tick();
 assert.equal(received.length,2);
 const {rows:[fact]}=await db.query(`SELECT tenant_id,account_id FROM business_archive.moderation_metric_facts WHERE id='late'`);
 assert.deepEqual(fact,{tenant_id:'tenant-a',account_id:'user-a'});
});
