import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {AssetsService} from '../../backend/assets/service.mjs';
import {normalizeImage} from '../../backend/assets/storage.mjs';
import {Database} from '../../src/data/database.js';
import {PgProductCoreUnitOfWork} from '../../src/data/repositories/product-core.js';
import {BusinessError} from '../../backend/errors.mjs';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {ImageNormalizer} from '../../src/business/assets/normalization.js';
import {UpstreamLegacyImages} from '../../src/infrastructure/assets/legacy.js';

const image=async color=>(await sharp({create:{width:2,height:3,channels:4,background:color}}).png().toBuffer()).toString('base64');
test('asset migration preserves prepare/storage/finish, permissions, references and retryable cleanup',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'asset_migration');t.after(async()=>{await db.close();pg.close();});await db.migrate();await new PgProductCoreUnitOfWork(db).migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('owner','tenant','owner'),('reader','tenant','reader')");
 const account={id:'owner',credential:'fixture'},reader={id:'reader'},objects=new Map(),puts=[],deletes=[];let beforePut,readHook,putError=false,deleteError=false,unavailable=false,enforceCount=0;
 const storage={legacyHost:'legacy.invalid',async put(key,data){puts.push(key);if(beforePut)await beforePut(key);if(putError)throw new Error('OSS failed');objects.set(key,Buffer.from(data));},async sign(key){return 'signed:'+key;},async read(key){if(readHook)await readHook(key);return objects.get(key);},async delete(key){deletes.push(key);if(deleteError)throw new Error('OSS failed');objects.delete(key);}};
 const assets=new AssetsService(db,storage,'https://unused.invalid');assets.product={enforce:async(_account,{client})=>{enforceCount++;assert.ok(client!==db);if(unavailable)throw new BusinessError(403,'account_unavailable','停用');}};
 const data=await image('red'),other=await image('blue');let first;
 await t.test('prepare commits and releases account lock before storage; finish grants once',async()=>{
  beforePut=async key=>{const row=(await db.query('SELECT * FROM assets WHERE object_key=$1',[key])).rows[0];assert.equal(row.status,'pending');assert.equal((await db.query("SELECT count(*)::int n FROM idempotency WHERE key='upload-first:prepare'")).rows[0].n,1);await db.transaction(async c=>{const lock=(await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('account:owner',0)) locked")).rows[0];assert.equal(lock.locked,true);});};
  first=await assets.upload(account,'upload-first',{data});beforePut=undefined;assert.equal(enforceCount,2);assert.deepEqual({width:first.width,height:first.height},{width:2,height:3});assert.equal(puts.length,1);
  const row=(await db.query('SELECT * FROM assets WHERE id=$1',[first.id])).rows[0];assert.equal(row.status,'ready');assert.ok(row.updated_at instanceof Date);assert.equal((await db.query('SELECT * FROM asset_references WHERE asset_id=$1',[first.id])).rows.length,1);
  assert.deepEqual(await assets.upload(account,'upload-first',{data}),first);assert.equal(puts.length,1);assert.equal(enforceCount,2);
  await assert.rejects(assets.upload(account,'upload-first',{data:other}),{code:'idempotency_conflict',status:409});
 });
 await t.test('storage failure leaves prepared pending identity and retries identical object key',async()=>{
  putError=true;await assert.rejects(assets.upload(account,'upload-failed',{data}),{code:'asset_storage_error',status:502});const key=puts.at(-1);putError=false;
  assert.equal((await db.query('SELECT status FROM assets WHERE object_key=$1',[key])).rows[0].status,'pending');const retry=await assets.upload(account,'upload-failed',{data});assert.equal(puts.at(-1),key);assert.equal((await assets.readable(account,retry.id)).status,'ready');
 });
 await t.test('account deactivation during storage prevents finish grants and marks exact pending asset deleting',async()=>{
  beforePut=async()=>{unavailable=true;};await assert.rejects(assets.upload(account,'upload-deactivate',{data}),{code:'account_unavailable',status:403});beforePut=undefined;unavailable=false;
  const row=(await db.query('SELECT * FROM assets WHERE object_key=$1',[puts.at(-1)])).rows[0];assert.equal(row.status,'deleting');assert.equal((await db.query('SELECT * FROM asset_references WHERE asset_id=$1',[row.id])).rows.length,0);
  await assert.rejects(assets.upload(account,'upload-deactivate',{data}),{code:'asset_expired'});
 });
 await t.test('finish failure after storage retains pending asset and retries storage without hidden compensation',async()=>{
  let n=0;assets.product={enforce:async()=>{if(++n===2)throw new BusinessError(503,'temporary_finish','busy');}};
  await assert.rejects(assets.upload(account,'upload-finish-fail',{data}),{code:'temporary_finish'});const key=puts.at(-1);assert.equal((await db.query('SELECT status FROM assets WHERE object_key=$1',[key])).rows[0].status,'pending');
  assets.product={enforce:async()=>{}};await assets.upload(account,'upload-finish-fail',{data});assert.equal(puts.filter(value=>value===key).length,2);
 });
 await t.test('legacy mapped upload skips remote read and encoding, retaining owned ready mapping',async()=>{
  const legacy='a'.repeat(64);await db.query('INSERT INTO legacy_assets(account_id,legacy_id,asset_id) VALUES($1,$2,$3)',[account.id,legacy,first.id]);const calls=puts.length;
  assert.deepEqual(await assets.upload(account,'upload-legacy-mapped',{legacy_image_id:legacy}),first);assert.equal(puts.length,calls);
  await assert.rejects(assets.upload(account,'short',{legacy_image_id:'invalid'}),{code:'idempotency_key_required'});
 });
 await t.test('reference replacement preserves conversation history and refuses unimported publication images',async()=>{
  await db.transaction(c=>assets.references(c,account,'conversation','conversation',{imageId:first.id}));await db.transaction(c=>assets.references(c,account,'conversation','conversation',{}));
  assert.equal((await db.query("SELECT * FROM asset_references WHERE kind='conversation' AND resource_id='conversation'")).rows.length,1);
  await db.transaction(c=>assets.references(c,account,'work','work-ref',{imageId:first.id}));await db.transaction(c=>assets.references(c,account,'work','work-ref',{}));assert.equal((await db.query("SELECT * FROM asset_references WHERE kind='work' AND resource_id='work-ref'")).rows.length,0);
  await assert.rejects(db.transaction(c=>assets.references(c,account,'publication','publication',{imageId:'legacy'},{publication:true})),{code:'asset_migration_required',status:409});
  await assert.rejects(db.transaction(c=>assets.privateAccess(c,reader,first.id)),{code:'asset_not_found'});
 });
 await t.test('public content access requires live source and rechecks permission after storage read',async()=>{
  await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('source','owner','character','source','{}')");await db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility) VALUES('publication','owner','source','character','source','{}','public')");
  await db.transaction(c=>assets.grant(c,account,first.id,'publication','publication'));
  assert.match((await assets.resolve(reader,first.id)).url,/^signed:/);assert.equal((await assets.content(reader,first.id)).toString('ascii',8,12),'WEBP');
  readHook=()=>db.query("UPDATE shared_works SET visibility='private' WHERE id='publication'");await assert.rejects(assets.content(reader,first.id),{code:'asset_not_found',status:404});readHook=undefined;
  await assert.rejects(assets.resolve(reader,first.id),{code:'asset_not_found'});
 });
 await t.test('corrupt payload and declared oversize retain storage/read error boundaries',async()=>{
  const row=await assets.readable(account,first.id),stored=objects.get(row.object_key);objects.set(row.object_key,Buffer.from('bad'));await assert.rejects(assets.content(account,first.id),{code:'asset_storage_error',status:502});objects.set(row.object_key,stored);
  await db.query('UPDATE assets SET bytes=$2 WHERE id=$1',[first.id,17*1024*1024]);await assert.rejects(assets.content(account,first.id),{code:'asset_read_too_large',status:413});await db.query('UPDATE assets SET bytes=$2 WHERE id=$1',[first.id,stored.length]);
 });
 await t.test('collection skips assets locked by reference writers and honors references after commit',async()=>{
  const id='asset_33333333-3333-3333-3333-333333333333',key='webapp2-assets/'+id+'.webp';
  await db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes,updated_at) VALUES($1,'owner',$2,'ready',1,1,1,now()-interval '6 minutes')",[id,key]);
  let release,locked;const held=new Promise(resolve=>{locked=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const writer=db.transaction(async c=>{await assets.grant(c,account,id,'work','retained');locked();await gate;});await held;await assets.collect();assert.equal(deletes.includes(key),false);release();await writer;await assets.collect();assert.equal(deletes.includes(key),false);
  await db.query('DELETE FROM asset_references WHERE asset_id=$1',[id]);await assets.collect();assert.equal(deletes.includes(key),true);
 });
 await t.test('release retains shared references; cleanup retries same object and never collects referenced images',async()=>{
  assert.equal((await db.transaction(c=>assets.remove(c,account,first.id,{}))).retained,true);
  const free=await assets.upload(account,'upload-cleanup',{data});assert.equal((await db.transaction(c=>assets.remove(c,account,free.id,{}))).retained,false);const row=(await db.query('SELECT * FROM assets WHERE id=$1',[free.id])).rows[0];
  deleteError=true;await assets.collect();assert.equal((await db.query('SELECT status FROM assets WHERE id=$1',[free.id])).rows[0].status,'deleting');deleteError=false;await assets.collect();assert.equal((await db.query('SELECT status FROM assets WHERE id=$1',[free.id])).rows[0].status,'deleted');assert.equal(deletes.filter(key=>key===row.object_key).length,2);assert.equal((await db.query('SELECT status FROM assets WHERE id=$1',[first.id])).rows[0].status,'ready');
  await assert.rejects(assets.upload(account,'upload-cleanup',{data}),{code:'asset_expired'});
 });
});

test('image normalization keeps real WebP transformation and singleton busy/limit rules',async()=>{
 const encoded=await image('green'),normalized=await normalizeImage(encoded);assert.equal(normalized.width,2);assert.equal(normalized.height,3);assert.equal(normalized.data.toString('ascii',8,12),'WEBP');
 await assert.rejects(normalizeImage(''),{code:'invalid_image',status:413});await assert.rejects(normalizeImage('!'),{code:'invalid_image',status:400});await assert.rejects(normalizeImage(Buffer.from('broken').toString('base64')),{code:'invalid_image',status:422});
 let finish;const normalizer=new ImageNormalizer({inspect:()=>new Promise(resolve=>{finish=resolve;})});const first=normalizer.normalize(encoded);await assert.rejects(normalizer.normalize(encoded),{code:'image_busy',kind:'rate_limited'});finish({metadata:{format:'gif',pages:61,width:1,height:1},encode:async()=>normalized});await assert.rejects(first,{code:'animation_too_large'});
 const subsequent=normalizer.normalize(encoded);finish({metadata:{format:'png',width:2,height:3},encode:async()=>normalized});assert.equal((await subsequent).width,2);
});

test('legacy image network adapter keeps allowlisted HTTPS, bounded read and legacy failure mapping',async()=>{
 const id='b'.repeat(64),calls=[];const fetcher=async(url,options)=>{calls.push({url:String(url),options});return calls.length===1?Response.json({images:{[id]:{url:'https://legacy.invalid/image'}}}):new Response(Buffer.from('fixture'));};
 const legacy=new UpstreamLegacyImages('https://upstream.invalid',fetcher);assert.equal(await legacy.read({id:'a',credential:'token'},id,'legacy.invalid'),Buffer.from('fixture').toString('base64'));assert.equal(calls[0].options.headers.Authorization,'Bearer token');assert.equal(calls[1].options.redirect,'error');
 let count=0;const denied=new UpstreamLegacyImages('https://upstream.invalid',async()=>{count++;return Response.json({images:{[id]:{url:'https://other.invalid/image'}}});});await assert.rejects(denied.read({id:'a'},id,'legacy.invalid'),{code:'legacy_asset_unavailable',kind:'upstream'});assert.equal(count,1);
});

test('OSS configuration and adapter preserve private object keys, upload headers and bounded streams',async t=>{
 const {assetStorageFromConfig}=await import('../../backend/assets/storage.mjs');
 const {default:OSS}=await import('ali-oss');const {Readable}=await import('node:stream');
 const names=['WEBAPP2_OSS_ENV_FILE','WEBAPP2_OSS_KEYS_FILE','OSS_ACCESS_KEY_ID','OSS_ACCESS_KEY_SECRET','OSS_SECURITY_TOKEN','OSS_BUCKET','OSS_ENDPOINT'],prior=Object.fromEntries(names.map(name=>[name,process.env[name]]));
 const methods=['put','getStream','delete'],original=Object.fromEntries(methods.map(name=>[name,OSS.prototype[name]]));
 t.after(()=>{for(const name of names){if(prior[name]===undefined)delete process.env[name];else process.env[name]=prior[name];}for(const name of methods)OSS.prototype[name]=original[name];});
 for(const name of names)delete process.env[name];
 assert.equal(assetStorageFromConfig({allowLegacyFiles:false}),null);
 process.env.OSS_ACCESS_KEY_ID='fixture-access-key';assert.throws(()=>assetStorageFromConfig({allowLegacyFiles:false}),/Incomplete OSS/);
 process.env.OSS_ACCESS_KEY_SECRET='fixture-secret';process.env.OSS_ENDPOINT='http://oss.invalid';assert.throws(()=>assetStorageFromConfig({allowLegacyFiles:false}),/Invalid OSS endpoint/);
 process.env.OSS_ENDPOINT='https://oss.invalid';process.env.OSS_BUCKET='fixture-bucket';
 const storage=assetStorageFromConfig({allowLegacyFiles:false}),key='webapp2-assets/asset_11111111-1111-1111-1111-111111111111.webp';assert.equal(storage.legacyHost,'fixture-bucket.oss.invalid');
 await assert.rejects(storage.put('outside/file',Buffer.from('x')),/Invalid asset object key/);assert.throws(()=>storage.sign('outside/file'),/Invalid asset object key/);
 let put,deleted,stream;OSS.prototype.put=async(...args)=>{put=args;};OSS.prototype.delete=async value=>{deleted=value;};
 await storage.put(key,Buffer.from('data'));assert.deepEqual(put[2].headers,{'x-oss-object-acl':'private','Content-Type':'image/webp','Cache-Control':'private, max-age=300'});assert.equal(new URL(storage.sign(key)).protocol,'https:');
 OSS.prototype.getStream=async()=>({stream:stream=Readable.from([Buffer.from('one'),Buffer.from('two')]),res:{headers:{'content-length':'6'}}});assert.equal((await storage.read(key)).toString(),'onetwo');assert.equal(stream.destroyed,true);
 OSS.prototype.getStream=async()=>({stream:stream=Readable.from([Buffer.from('x')]),res:{headers:{'content-length':String(17*1024*1024)}}});await assert.rejects(storage.read(key),/Asset read limit/);assert.equal(stream.destroyed,true);
 OSS.prototype.getStream=async()=>({stream:stream=Readable.from([Buffer.alloc(17*1024*1024)]),res:{headers:{}}});await assert.rejects(storage.read(key),/Asset read limit/);assert.equal(stream.destroyed,true);await storage.delete(key);assert.equal(deleted,key);
});
