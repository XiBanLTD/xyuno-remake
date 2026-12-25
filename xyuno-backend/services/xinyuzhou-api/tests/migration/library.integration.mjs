import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Database} from '../../src/data/database.js';
import {PgProductCoreUnitOfWork,PgProductCoreRepository} from '../../src/data/repositories/product-core.js';
import {ProductCore} from '../../src/business/product/core.js';
import {libraryMethods} from '../../src/runtime/product-library.js';
import {withFeatured} from '../../src/runtime/product-featured.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {legacyAsync} from '../../src/api/failures.js';

test('library and featured migration preserves catalog visibility, collection notifications, history and legacy import',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'library_migration');t.after(async()=>{await db.close();pg.close();});await db.migrate();
 const unit=new PgProductCoreUnitOfWork(db),core=new ProductCore(unit,'library_test_events');
 await core.migrate();
 const author=(await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('author','tenant','author','{\"name\":\"创作者\"}') RETURNING *")).rows[0];
 const reader=(await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('reader','tenant','reader','{\"name\":\"读者\"}') RETURNING *")).rows[0];
 const youth=(await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('youth','tenant','youth','{}') RETURNING *")).rows[0];
 await db.query("INSERT INTO product_safety(account_id,age,youth_enabled) VALUES('youth',16,true)");
 await db.query("INSERT INTO personal_works(id,account_id,kind,name,content,client_ref) VALUES('work-author','author','character','原作品','{\"tags\":[\"标签\",\"测试\"],\"categories\":[\"BG\"],\"introduction\":\"简介\"}','local-role'),('work-reader','reader','character','私人角色','{}','reader-role')");
 await db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status,age_rating) VALUES('pub-general','author','work-author','character','公开角色','{\"tags\":[\"标签\",\"测试\"],\"categories\":[\"BG\"],\"introduction\":\"简介\"}','public','approved','general'),('pub-adult','author','work-author','character','成人角色','{\"tags\":[\"成人\"]}','public','approved','adult'),('pub-pending','author','work-author','character','未审核','{\"tags\":[\"隐藏\"]}','public','pending','general')");
 const host={...libraryMethods,
  enforce:(a,{client,...options}={})=>legacyAsync(()=>core.enforce(a,options,new PgProductCoreRepository(client||db))),
  publication:(c,a,id,options)=>legacyAsync(()=>core.publication(new PgProductCoreRepository(c),a,id,options)),
  account:(c,id)=>legacyAsync(()=>core.account(new PgProductCoreRepository(c),id)),
  event:(c,a,kind,id,payload)=>legacyAsync(()=>core.event(new PgProductCoreRepository(c),a,kind,id,payload)),
  blocked:(c,a,b)=>core.blocked(new PgProductCoreRepository(c),a,b),
  works:{publicGet:async(c,a,id,_lock,safety)=>{const p=await core.publication(new PgProductCoreRepository(c),a,id,{safety});return{...p,author_id:p.account_id};}},
  like:async()=>({delegated:'like'}),comments:async()=>({delegated:'comments'}),
 };
 const invoke=(name,{account=reader,method='GET',body={},params=[],query=new URLSearchParams(),...rest}={})=>db.transaction(async c=>host[name](c,{account,method,body,params,query,safety:await host.enforce(account,{client:c}),...rest}));
 await t.test('catalog tags and status use same scope, duplicate IDs remain harmless',async()=>{
  const tags=await invoke('catalogTags');assert(tags.items.some(r=>r.tag==='标签'));assert(!tags.items.some(r=>r.tag==='隐藏'));
  const catalog=await invoke('catalogWorks',{query:new URLSearchParams('view=card&tags=标签&tags=测试&orientation=BG')});assert.deepEqual(catalog.items.map(r=>r.id),['pub-general']);assert.ok(catalog.items[0].updated_at instanceof Date);
  const visible=await invoke('catalogStatus',{query:new URLSearchParams('ids=pub-general&ids=pub-pending&ids=pub-general&stats=1')});assert.deepEqual(visible.items.map(r=>r.id),['pub-general']);
  const youthList=await invoke('catalogWorks',{account:youth});assert.deepEqual(youthList.items.map(r=>r.id),['pub-general']);
  await db.query("INSERT INTO product_relations(id,account_id,target_id,kind,status) VALUES('block-fixture','reader','author','block','active')");
  assert.equal((await invoke('catalogWorks')).items.length,0);assert.equal((await invoke('catalogTags')).items.length,0);
  await db.query("DELETE FROM product_relations WHERE account_id='reader' AND kind='block'");
 });
 await t.test('featured metadata and weighted heat are runtime-only and expire without mutating content',async()=>{
  await db.query("UPDATE shared_works SET heat_seed=500 WHERE id='pub-general'");
  await db.query("INSERT INTO publication_push_weights(publication_id,tenant_id,multiplier_bps,expires_at,updated_by) VALUES('pub-general','tenant',20000,now()+interval '1 hour','operator')");
  const catalog=await invoke('catalogWorks',{query:new URLSearchParams('sort=recommend')});const pub=catalog.items.find(r=>r.id==='pub-general');assert.equal(pub.featured,true);assert.ok(pub.featured_until instanceof Date);assert.equal(pub.heat,1000);assert.equal(pub.content.featured,undefined);
  const hidden=await withFeatured(db,[{id:'pub-general',available:false}]);assert.equal(hidden[0].featured,false);assert.equal(hidden[0].featured_until,null);
  await db.query("UPDATE publication_push_weights SET expires_at=now()-interval '1 minute' WHERE publication_id='pub-general'");
  assert.equal((await invoke('catalogStatus',{query:new URLSearchParams('ids=pub-general')})).items[0].featured,false);
 });
 let album,collection;
 await t.test('albums and duplicate collections retain references and emit one atomic author notification',async()=>{
  album=await invoke('albums',{method:'POST',body:{name:'收藏夹'}});assert.ok(album.created_at instanceof Date);
  collection=await invoke('collections',{method:'POST',body:{publication_id:'pub-general',album_id:album.id}});
  assert.equal((await invoke('collections',{method:'POST',body:{publication_id:'pub-general'}})).id,collection.id);
  assert.equal((await db.query("SELECT count(*)::int n FROM product_events WHERE account_id='author' AND kind='collection'")).rows[0].n,1);
  assert.equal((await invoke('albums')).items[0].item_count,0);
  await invoke('collectionUpdate',{method:'PATCH',params:[collection.id],body:{album_id:album.id}});
  assert.equal((await invoke('albums')).items[0].item_count,1);
  const deleted=await invoke('albumUpdate',{method:'DELETE',params:[album.id]});assert.equal(deleted.collections_preserved,true);
  assert.equal((await invoke('collections')).items.length,1);assert.equal((await invoke('collections')).items[0].album_id,null);
  await assert.rejects(invoke('collectionUpdate',{account:author,method:'DELETE',params:[collection.id]}),{code:'not_found'});
 });
 await t.test('unavailable collections are masked while personal works remain accessible',async()=>{
  await invoke('collections',{method:'POST',body:{work_id:'work-reader'}});
  await db.query("UPDATE shared_works SET visibility='private' WHERE id='pub-general'");
  const list=await invoke('collections');const hidden=list.items.find(r=>r.id===collection.id);assert.equal(hidden.available,false);assert.equal(hidden.name,'内容已不可用');assert.deepEqual(hidden.content,{});assert.equal(hidden.interaction_publication_id,null);assert.equal(hidden.featured,false);
  assert.equal(list.items.find(r=>r.work_id==='work-reader').available,true);await db.query("UPDATE shared_works SET visibility='public' WHERE id='pub-general'");
 });
 await t.test('history deduplicates counted reads within thirty minutes and retains seven day query window',async()=>{
  const first=await invoke('history',{method:'POST',body:{publication_id:'pub-general'}});assert.equal(first.counted,true);assert.equal(first.read_count,1);
  const second=await invoke('history',{method:'POST',body:{publication_id:'pub-general'}});assert.equal(second.counted,false);assert.equal(second.read_count,1);
  await db.query("UPDATE product_read_receipts SET counted_at=now()-interval '31 minutes' WHERE account_id='reader'");
  assert.equal((await invoke('history',{method:'POST',body:{publication_id:'pub-general'}})).read_count,2);
  const history=await invoke('history');assert.equal(history.items[0].id,'pub-general');assert.ok(history.items[0].seen_at instanceof Date);
 });
 await t.test('legacy library import uses deterministic IDs and persists exactly one migration report',async()=>{
  await db.query('UPDATE accounts SET preferences=$2 WHERE id=$1',['reader',JSON.stringify({library:{albums:[{id:'old-album',name:'旧收藏夹'},null],collections:[{contentId:'reader-role',albumId:'old-album'},{contentId:'missing'}]}})]);
  await db.transaction(c=>host.migrateLegacyLibrary(c,reader));await db.transaction(c=>host.migrateLegacyLibrary(c,reader));
  const report=(await db.query("SELECT report FROM product_migrations WHERE account_id='reader' AND name='library-v1'")).rows[0].report;assert.deepEqual(report,{albums:1,collections:1,skipped:2});
  assert.equal((await db.query("SELECT count(*)::int n FROM product_albums WHERE id LIKE 'album_legacy_%' AND account_id='reader'")).rows[0].n,1);
 });
 await t.test('author and interaction views preserve count contracts and social delegations',async()=>{
  const profile=await invoke('author',{params:['author'],query:new URLSearchParams('publications=0')});assert.equal(profile.name,'创作者');assert.equal(profile.publications,undefined);
  const view=await invoke('workView',{params:['pub-general']});assert.equal(view.publication.id,'pub-general');assert.equal(view.interaction.collected,true);assert.equal(view.interaction.read_count,2);
  assert.deepEqual(await invoke('workLike',{params:['pub-general'],method:'POST'}),{delegated:'like'});assert.deepEqual(await invoke('workComments',{params:['pub-general']}),{delegated:'comments'});
 });
});
