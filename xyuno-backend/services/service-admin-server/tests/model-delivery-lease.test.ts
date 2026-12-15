import test from "node:test";
import assert from "node:assert/strict";
import {ModelDelivery} from "../src/business/model-delivery.js";
import {ModelCatalogService} from "../src/business/model-catalog.js";
const receipt={event_id:"12345678-1234-1234-1234-123456789012",sequence:"2",digest:"a".repeat(64)};
const node={tenant_id:"t",node_id:"n"};
test("lease response and failure validation use matched receipt",async()=>{
 let failures=0;
 const delivery=new ModelDelivery({
 latest:async()=>null,snapshot:async()=>JSON.stringify({...node,models:[]}),
 acknowledge:async()=> "2026-12-14T00:00:30.000Z",
 failure:async(_n,r,code)=>{assert.deepEqual(r,{...receipt,code});failures++;return true;}
 },async()=>[]);
 assert.deepEqual(await delivery.acknowledge(node,receipt),{ok:true,lease_expires_at:"2026-12-14T00:00:30.000Z"});
 await assert.rejects(delivery.acknowledge(node,{...receipt,code:"unknown"},true));
 assert.equal(failures,0);
 assert.deepEqual(await delivery.acknowledge(node,{...receipt,code:"apply_failed"},true),{ok:true});
});
test("status requires superadmin before reading data",async()=>{
 let reads=0;
 const service=new ModelCatalogService({deliveryStatus:async()=>{reads++;return []}} as any);
 await assert.rejects(service.handle({role:"admin"} as any,"GET",["delivery","status"],undefined));
 assert.equal(reads,0);
 assert.deepEqual(await service.handle({role:"superadmin"} as any,"GET",["delivery","status"],undefined),{items:[],lease_seconds:30});
});
import {LegacyResponseCleaner} from "../src/infrastructure/credentials.js";
import pg from "pg";
import {randomBytes} from "node:crypto";
import {PgModelCatalogStore} from "../src/data/model-catalog.js";
import {PgModelDelivery} from "../src/data/model-delivery.js";
test("isolated PG: initialization, scoped receipts, failure and renewal",async()=>{
 const admin=new pg.Pool({host:"127.0.0.1",database:"postgres"});
 const name="lease_test_"+randomBytes(8).toString("hex");
 await admin.query("CREATE DATABASE "+name);
 const pool=new pg.Pool({host:"127.0.0.1",database:name});
 try {
  const catalog=new PgModelCatalogStore(pool);
  await catalog.initialize();await catalog.initialize();
  const store=new PgModelDelivery(pool);
  assert.deepEqual(await catalog.deliveryStatus(),[]);
  await pool.query("INSERT INTO platform_model_outbox(event_id,tenant_id,node_id,sequence,digest,payload,emergency) VALUES($1,'t','n',2,$2,'{}',false)",[receipt.event_id,receipt.digest]);
  assert.equal(await store.acknowledge({...node,node_id:"other"},receipt),null);
  assert.equal(await store.acknowledge({...node,tenant_id:"other"},receipt),null);
  assert.equal(await store.failure(node,{...receipt,sequence:"1"},"apply_failed"),false);
  await store.failure(node,receipt,"apply_failed");
  assert.equal((await catalog.deliveryStatus())[0]!.lease_expires_at,null);
  const first=await store.acknowledge(node,receipt);
  const status=(await catalog.deliveryStatus())[0]!;
  const cleaned=new LegacyResponseCleaner([]).clean(status) as any;
  assert.equal(cleaned.acknowledged_at,status.acknowledged_at);
  assert.equal(cleaned.lease_expires_at,status.lease_expires_at);
  assert.match(cleaned.acknowledged_at,/^\d{4}-.*Z$/);
  assert.match(cleaned.lease_expires_at,/^\d{4}-.*Z$/);
  const ack=status.acknowledged_at;
  assert.equal((await catalog.deliveryStatus())[0]!.state,"confirmed");
  await store.failure(node,receipt,"apply_failed");
  assert.equal((await catalog.deliveryStatus())[0]!.state,"failed");
  const second=await store.acknowledge(node,receipt);
  assert.ok(second!>=first!);
  assert.deepEqual((await catalog.deliveryStatus())[0]!.acknowledged_at,ack);
  assert.equal((await catalog.deliveryStatus())[0]!.failure_code,null);
  await pool.query("UPDATE platform_model_outbox SET lease_expires_at=now()-interval '1 second'");
  assert.equal((await catalog.deliveryStatus())[0]!.state,"expired");
 } finally {await pool.end();await admin.query("DROP DATABASE "+name);await admin.end();}
});
