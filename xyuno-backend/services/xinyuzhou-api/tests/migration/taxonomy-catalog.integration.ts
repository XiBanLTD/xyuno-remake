import test from 'node:test';
import assert from 'node:assert/strict';
import { localCaseDatabase } from '../helpers/case-split-postgres.js';
import { Database } from '../../src/data/database.js';
import { PgLibraryRepository } from '../../src/data/repositories/product-library.js';
import { PgProductCoreUnitOfWork } from '../../src/data/repositories/product-core.js';
import { ProductCore } from '../../src/business/product/core.js';
import { LibraryService } from '../../src/business/product/library.js';
import { libraryQuery } from '../../src/api/product/library-query.js';
import type { LibraryScope } from '../../src/business/ports/product-library.js';
import type { TaxonomyTerm } from '../../src/business/ports/taxonomy.js';

test('catalog resolves renamed world and tag IDs before SQL pagination, preserves AND and visibility and aggregates aliases',async()=>{
 const isolated=await localCaseDatabase(),db=new Database(isolated.config,'catalog_test');
 try {
  await db.migrate();await new ProductCore(new PgProductCoreUnitOfWork(db),'taxonomy_test').migrate();
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('author','tenant','author'),('reader','tenant','reader')");
  await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('work','author','character','作品','{}')");
  for(const [id,tags,categories,visibility,moderation] of [
   ['old',['旧标签','额外'],['旧世界'],'public','approved'],['new',['新标签'],['新世界'],'public','approved'],
   ['hidden',['旧标签','额外'],['旧世界'],'private','approved'],['pending',['旧标签'],['旧世界'],'public','pending']
  ] as const) await db.query('INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status,age_rating) VALUES($1,\'author\',\'work\',\'character\',$1,$2,$3,$4,\'general\')',[id,JSON.stringify({tags,categories}),visibility,moderation]);
  const terms=[{id:'world-id',kind:'category',scope:'character',name:'新世界',aliases:['旧世界']},{id:'tag-id',kind:'tag',scope:'all',name:'新标签',aliases:['旧标签']}] as TaxonomyTerm[];
  const scope={library:new PgLibraryRepository(db),taxonomySnapshot:async()=>terms,featured:{activeWeights:async()=>[]},product:{enforce:async()=>({youth_enabled:false})}} as unknown as LibraryScope;
  const service=new LibraryService(), account={id:'reader',tenant_id:'tenant'};
  const read=(query:string)=>service.catalogWorks(scope,{account,query:libraryQuery(new URLSearchParams(query)),safety:{youth_enabled:false} as never});
  assert.deepEqual((await read('world=world-id&tags=tag-id&tags=额外')).items.map(r=>r.id),['old']);
  const renamed=await read('world=新世界&tags=新标签&view=card');
  assert.deepEqual(renamed.items.map(r=>r.id).sort(),['new','old']);
  assert.deepEqual((renamed.items.find(r=>r.id==='old')!.content as {categories:string[]}).categories,['新世界']);
  assert.deepEqual((await read('world=旧世界&tags=旧标签')).items.map(r=>r.id).sort(),['new','old']);
  const hot=await service.catalogTags(scope,{account,query:libraryQuery(new URLSearchParams()),safety:{youth_enabled:false} as never});
  assert.deepEqual(hot.items.find(r=>r.tag==='新标签'),{tag:'新标签',count:2});assert(!hot.items.some(r=>r.tag==='旧标签'));
  await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('story-work','author','story','故事','{}')");
  const extra = [
   ['custom','character',{tags:['旧标签'],tag_ids:[]}],
   ['world-tags','character',{tags:['旧世界']}],
   ['official-char','character',{tags:['旧角色词'],tag_ids:['char-scoped']}],
   ['official-story','story',{tags:['旧故事词'],tag_ids:['story-scoped']}],
   ['legacy-story','story',{tags:['旧故事词']}],
  ] as const;
  for(const [id,kind,content] of extra) await db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status,age_rating) VALUES($1,'author',$2,$3,$1,$4,'public','approved','general')",[id,kind==='story'?'story-work':'work',kind,JSON.stringify(content)]);
  terms.push(...[{id:'char-scoped',kind:'tag',scope:'character',name:'同名',aliases:['旧角色词']},{id:'story-scoped',kind:'tag',scope:'story',name:'同名',aliases:['旧故事词']}] as TaxonomyTerm[]);
  assert.deepEqual((await read('tags=story-scoped')).items.map(r=>r.id).sort(),['legacy-story','official-story']);
  assert.deepEqual((await read('tags=旧故事词')).items.map(r=>r.id).sort(),['legacy-story','official-story']);
  assert.deepEqual((await read('tags=同名')).items.map(r=>r.id).sort(),['legacy-story','official-char','official-story']);
  assert((await read('world=world-id')).items.some(r=>r.id==='world-tags'));
  assert(!(await read('tags=tag-id')).items.some(r=>r.id==='custom'));
  const custom=(await read('tags=旧标签&view=card')).items.find(r=>r.id==='custom')!;
  assert.deepEqual((custom.content as {tags:string[];tag_ids:string[]}).tags,['旧标签']);assert.deepEqual((custom.content as {tag_ids:string[]}).tag_ids,[]);
  const status=await service.catalogStatus(scope,{account,query:libraryQuery(new URLSearchParams('ids=custom')),safety:{youth_enabled:false} as never});
  assert.deepEqual((status.items[0]!.content as {tags:string[]}).tags,['旧标签']);
  const customHot=await service.catalogTags(scope,{account,query:libraryQuery(new URLSearchParams()),safety:{youth_enabled:false} as never});
  assert.deepEqual(customHot.items.find(r=>r.tag==='旧标签'),{tag:'旧标签',count:1});
  assert.deepEqual(customHot.items.find(r=>r.tag==='新标签'),{tag:'新标签',count:2});
  const noPeer={...scope,taxonomySnapshot:undefined};
  await assert.rejects(service.catalogWorks(noPeer,{account,query:libraryQuery(new URLSearchParams('world=不是原世界观')),safety:{youth_enabled:false} as never}),{code:'invalid_field'});
  await db.query("INSERT INTO product_relations(id,account_id,target_id,kind,status) VALUES('blocked','reader','author','block','active')");
  assert.equal((await read('world=world-id')).items.length,0);
  assert.equal((await service.catalogTags(scope,{account,query:libraryQuery(new URLSearchParams()),safety:{youth_enabled:false} as never})).items.length,0);
 } finally {await db.close();await isolated.close();}
});
