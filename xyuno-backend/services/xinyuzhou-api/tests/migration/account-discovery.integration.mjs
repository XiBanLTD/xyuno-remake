import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { migrateCaseSchema } from '../../src/data/cases/migrations.js';
import { PgUserSummaryStore } from '../../src/data/ingest/user-summaries.js';
import { AccountDiscovery } from '../../src/business/ingest/account-discovery.js';
import { UserSync } from '../../src/business/ingest/user-sync.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';
test('account discovery persists page cursor, replays failures and converges new accounts and newer profile/status revisions',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'public');t.after(async()=>{await db.close();pg.close();});await migrateCaseSchema(db);
 const store=new PgUserSummaryStore(db), source='https://client.invalid';
 const a={id:'a',tenant_id:'one',upstream_user_id:'a',display:{name:'first'},revision:1,product_status:'active',created_at:'2026-01-01T00:00:00Z',days:[],next_day:null,email:'old@example.com'};
 const b={...a,id:'b',upstream_user_id:'b',tenant_id:'two'};
 let unavailable=false;
 const reader={list:async cursor=>{if(unavailable)throw Error('source unavailable');return cursor?{items:[b],next_cursor:null}:{items:[a],next_cursor:'next'};},read:async id=>id==='a'?structuredClone(a):structuredClone(b)};
 await new AccountDiscovery(source,store,reader).tick();assert.equal(await store.discoveryCursor(source),'next');
 const sync=new UserSync(store,reader);assert.equal(await sync.tick(),1);assert.equal((await store.get('a')).display_name,'first');
 unavailable=true;await assert.rejects(new AccountDiscovery(source,store,reader).tick(),/source unavailable/);assert.equal(await store.discoveryCursor(source),'next');
 unavailable=false;await new AccountDiscovery(source,store,reader).tick();assert.equal(await store.discoveryCursor(source),'');assert.equal(await sync.tick(),1);assert.equal((await store.get('b')).tenant_id,'two');
 Object.assign(a,{revision:2,display:{name:'changed'},product_status:'suspended',suspension_reason:'reason',email:null});
 await new AccountDiscovery(source,store,reader).tick();assert.equal(await sync.tick(),1);
 const changed=await store.get('a');assert.equal(changed.display_name,'changed');assert.equal(changed.status,'suspended');assert.equal(changed.account_revision,2);assert.equal(changed.email,null);
 // An older in-flight read cannot replace the newer account copy.
 await store.saveData('a',new Date().toISOString(),{...a,revision:1,display:{name:'stale'}},{tenant_id:'one',upstream_user_id:'a',display_name:'stale',status:'active',registration_source:null,created_at:a.created_at,xiaohongshu_id:null,is_beta:null,suspension_reason:null,account_revision:1,email:null,phone:null});
 assert.equal((await store.get('a')).display_name,'changed');
 // Never interpret absent pages as deletes, and never revive an explicit ingestion tombstone.
 await store.apply({account_id:'b',revision:99n,deleted:true,values:{}});await store.observeAccount(b);assert.equal(await store.get('b'),undefined);
 const repeating=new AccountDiscovery(source,store,{list:async()=>({items:[],next_cursor:await store.discoveryCursor(source)})});await assert.rejects(repeating.tick(),{code:'invalid_account_page'});
});
