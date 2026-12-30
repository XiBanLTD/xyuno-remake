import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {socialRoutes} from '../../src/api/product/social-routes.js';
import {libraryRoutes} from '../../src/api/product/library-routes.js';
const manifest=[...socialRoutes,...libraryRoutes].flatMap(route=>route.methods.map(method=>({method,path:'/api/v1'+route.pattern.source.slice(1,-1).replaceAll('\\/','/').replaceAll('([^/]+)',':id')})));
function routeFor(method,path){const pathname=path.split('?')[0];const found=manifest.find(row=>row.method===method&&new RegExp('^'+row.path.replaceAll(':id','[^/]+')+'$').test(pathname));assert.ok(found,method+' '+path+' is in owned endpoint manifest');return found.path;}
const includesId=id=>value=>assert.ok(value.items.some(item=>item.id===id));
const excludesId=id=>value=>assert.ok(!value.items.some(item=>item.id===id));
async function socketPeer(url){
 const socket=new WebSocket(url,'xinban.social.v1'),frames=[],waiters=[];socket.on('error',()=>{});socket.on('message',raw=>{frames.push(JSON.parse(raw.toString()));for(const wake of [...waiters])wake();});await once(socket,'open');
 return{socket,send:value=>socket.send(JSON.stringify(value)),wait(predicate){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{waiters.splice(waiters.indexOf(check),1);reject(new Error('Social frame timeout: '+JSON.stringify(frames)));},3000);function check(){const index=frames.findIndex(predicate);if(index<0)return;clearTimeout(timer);waiters.splice(waiters.indexOf(check),1);resolve(frames.splice(index,1)[0]);}waiters.push(check);check();});},async close(){if(socket.readyState===WebSocket.CLOSED)return;const closed=once(socket,'close');socket.close();await closed;}};
}

test('every social/library/catalog/author route performs its real HTTP business flow',async t=>{
 const f=await endpointFixture(t,'social_library');
 const request=(method,path,body,expect={})=>f.call(method,'/api/v1'+path,body,{route:routeFor(method,'/api/v1'+path),...expect});
 const accountIds={};for(const actor of ['alice','bob','carol','reader'])accountIds[actor]=(await f.account(actor)).account_id;
 const {alice,bob,carol,reader}=accountIds;
 await f.db.query("UPDATE accounts SET display=jsonb_build_object('name',upstream_user_id,'bio','endpoint fixture') WHERE id=ANY($1::text[])",[Object.values(accountIds)]);
 await request('GET','/social/users?q='+encodeURIComponent(bob),undefined,{verify:includesId(bob)});
 await request('GET','/social/users?limit=0',undefined,{status:400,code:'invalid_pagination'});
 const friend=await request('POST','/social/relations',{target_id:bob,kind:'friend_request'},{key:'social-friend-request',verify:r=>{assert.equal(r.status,'pending');assert.equal(r.target_id,bob);}});
 await request('POST','/social/friends/'+friend.id+'/accept',{}, {actor:'carol',status:404,code:'not_found'});
 await request('POST','/social/friends/'+friend.id+'/accept',{}, {actor:'bob',verify:r=>assert.equal(r.status,'accepted')});
 await request('GET','/social/relations',undefined,{verify:includesId(friend.id)});
 await request('POST','/social/relations',{target_id:bob,kind:'friend_request'},{key:'social-friend-request',verify:r=>assert.equal(r.id,friend.id)});
 await request('POST','/social/relations',{target_id:carol,kind:'friend_request'},{key:'social-friend-request',status:409,code:'idempotency_conflict'});
 const follow=await request('POST','/social/relations',{target_id:bob,kind:'follow'},{verify:r=>assert.equal(r.status,'active')});
 const thirdFriend=await request('POST','/social/relations',{target_id:carol,kind:'friend_request'},{verify:r=>assert.equal(r.status,'pending')});
 await request('POST','/social/friends/'+thirdFriend.id+'/accept',{}, {actor:'carol',verify:r=>assert.equal(r.status,'accepted')});
 const post=await request('POST','/social/posts',{text:'HTTP好友动态'},{key:'social-post-create',verify:r=>{assert.equal(r.text,'HTTP好友动态');assert.equal(r.visibility,'friends');}});
 await request('POST','/social/posts',{text:'HTTP好友动态'},{key:'social-post-create',verify:r=>assert.equal(r.id,post.id)});
 await request('GET','/social/posts?author_id='+alice,undefined,{actor:'bob',verify:includesId(post.id)});
 await request('GET','/social/posts',undefined,{actor:'reader',verify:excludesId(post.id)});
 await request('GET','/social/posts/'+post.id+'/comments',undefined,{actor:'reader',status:404,code:'not_found'});
 const comment=await request('POST','/social/posts/'+post.id+'/comments',{text:'HTTP好友评论',mentions:[alice]},{actor:'bob',verify:r=>{assert.equal(r.target_id,post.id);assert.deepEqual(r.mentions,[alice]);}});
 await request('GET','/social/posts/'+post.id+'/comments',undefined,{actor:'bob',verify:includesId(comment.id)});
 // G2：逐条已读——只写本人、本类别的事件，重放与他人的请求不改计数。
 const commentEvents=await request('GET','/social/events?category=comments&limit=30',undefined,{verify:r=>{assert.ok(r.items.length>=1);assert.ok(r.items.every(row=>row.read_at===false));}});
 const eventSeqs=commentEvents.items.map(row=>row.seq);
 await request('POST','/social/events/read-items',{category:'comments',seqs:eventSeqs},{actor:'bob',verify:r=>assert.deepEqual(r,{read_count:0})});
 await request('POST','/social/events/read-items',{category:'comments',seqs:eventSeqs},{verify:r=>assert.deepEqual(r,{read_count:eventSeqs.length})});
 await request('POST','/social/events/read-items',{category:'comments',seqs:eventSeqs},{verify:r=>assert.deepEqual(r,{read_count:0})});
 await request('POST','/social/events/read-items',{category:'nope',seqs:eventSeqs},{status:400,code:'invalid_field'});
 await request('POST','/social/posts/'+post.id+'/like',{liked:true},{actor:'bob',verify:r=>{assert.equal(r.count,1);assert.equal(r.liked,true);}});
 await request('POST','/social/posts/'+post.id+'/like',{liked:true},{actor:'bob',verify:r=>assert.equal(r.count,1)});
 await request('DELETE','/social/comments/'+comment.id,{}, {actor:'alice',status:404,code:'not_found'});
 await request('DELETE','/social/comments/'+comment.id,{}, {actor:'bob',verify:r=>assert.equal(r.deleted,true)});
 await request('GET','/social/posts/'+post.id+'/comments',undefined,{actor:'bob',verify:excludesId(comment.id)});
 await request('DELETE','/social/posts/'+post.id,{}, {actor:'bob',status:404,code:'not_found'});
 await request('DELETE','/social/posts/'+post.id,{}, {verify:r=>assert.equal(r.deleted,true)});
 await request('GET','/social/posts',undefined,{actor:'bob',verify:excludesId(post.id)});
 const direct=await request('POST','/social/threads',{kind:'direct',member_ids:[bob]},{verify:r=>assert.equal(r.kind,'direct')});
 await request('POST','/social/threads',{kind:'direct',member_ids:[alice]},{actor:'bob',verify:r=>assert.equal(r.id,direct.id)});
 await request('GET','/social/threads',undefined,{actor:'bob',verify:includesId(direct.id)});
 await request('GET','/social/threads/'+direct.id,undefined,{actor:'bob',verify:r=>assert.deepEqual(r.members.map(m=>m.account_id).sort(),[alice,bob].sort())});
 await request('GET','/social/threads/'+direct.id+'/messages',undefined,{actor:'carol',status:404,code:'not_found'});
 const message=await request('POST','/social/threads/'+direct.id+'/messages',{text:'HTTP持久私信'},{key:'social-direct-message',verify:r=>{assert.equal(r.seq,1);assert.equal(r.text,'HTTP持久私信');}});
 await request('POST','/social/threads/'+direct.id+'/messages',{text:'HTTP持久私信'},{key:'social-direct-message',verify:r=>assert.equal(r.id,message.id)});
 await request('POST','/social/threads/'+direct.id+'/messages',{text:'冲突私信'},{key:'social-direct-message',status:409,code:'idempotency_conflict'});
 const reply=await request('POST','/social/threads/'+direct.id+'/messages',{text:'HTTP回复'},{actor:'bob',verify:r=>assert.equal(r.seq,2)});
 await request('GET','/social/threads/'+direct.id+'/messages?after=0&limit=1',undefined,{actor:'bob',verify:r=>{assert.equal(r.items[0].id,message.id);assert.equal(r.has_more,true);assert.equal(r.after_cursor,1);}});
 await request('GET','/social/threads/'+direct.id+'/messages?before=2',undefined,{actor:'bob',verify:r=>assert.deepEqual(r.items.map(m=>m.id),[message.id])});
 await request('GET','/social/threads/'+direct.id+'/messages?after=0&before=2',undefined,{actor:'bob',status:400,code:'invalid_pagination'});
 await request('POST','/social/threads/'+direct.id+'/read',{through_seq:reply.seq},{verify:r=>assert.equal(r.through_seq,2)});
 await request('POST','/social/threads/'+direct.id+'/read',{through_seq:0},{verify:r=>assert.equal(r.through_seq,2)});
 await request('POST','/social/threads/'+direct.id+'/read',{through_seq:99},{status:400,code:'invalid_cursor'});
 const group=await request('POST','/social/threads',{kind:'group',title:'HTTP群组',member_ids:[bob]},{verify:r=>assert.equal(r.title,'HTTP群组')});
 await request('PATCH','/social/threads/'+group.id,{title:'越权修改'},{actor:'bob',status:403,code:'permission_denied'});
 await request('PATCH','/social/threads/'+group.id,{title:'HTTP群组改名'},{verify:r=>assert.equal(r.title,'HTTP群组改名')});
 await request('PATCH','/social/threads/'+group.id+'/members',{add:[carol]},{verify:r=>assert.equal(r.member_count,3)});
 await request('GET','/social/threads/'+group.id,undefined,{actor:'carol',verify:r=>assert.equal(r.members.length,3)});
 await request('PATCH','/social/threads/'+group.id+'/members',{remove:[carol]},{verify:r=>assert.equal(r.member_count,2)});
 await request('GET','/social/threads/'+group.id,undefined,{actor:'carol',status:404,code:'not_found'});
 await request('GET','/social/inbox',undefined,{actor:'bob',verify:r=>{assert.ok(r.threads.items.some(item=>item.id===direct.id));assert.equal(typeof r.unread,'object');}});
 const events=await request('GET','/social/events?after=0&limit=100',undefined,{actor:'bob',verify:r=>{assert.ok(r.items.some(row=>row.kind==='message'&&row.payload.message_id===message.id));assert.ok(r.unread_count>=1);}});
 await request('POST','/social/events/read',{through_seq:events.next_cursor},{actor:'bob',verify:r=>assert.equal(String(r.through_seq),String(events.next_cursor))});
 await request('GET','/social/events?after=0&limit=100',undefined,{actor:'bob',verify:r=>assert.equal(r.unread_count,0)});
 await request('GET','/social/events?after=0&before=2',undefined,{status:400,code:'invalid_pagination'});
 await request('DELETE','/social/relations/'+follow.id,{}, {actor:'carol',status:404,code:'not_found'});
 await request('DELETE','/social/relations/'+follow.id,{}, {verify:r=>assert.equal(r.deleted,true)});

 // Only immutable fixture resources are seeded here. Every owned endpoint is
 // exercised over the running Express server; no service method is called.
 const publicId='pub-endpoint-public',privateId='pub-endpoint-private',personalId='work-endpoint-bob';
 const content={identity:'端点测试角色',opening:'欢迎',introduction:'公开简介',tags:['端点标签','第二标签'],categories:['BG','单人卡']};
 for(const [id,owner,visibility]of [[publicId,alice,'public'],[privateId,alice,'private']]){
  await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES($1,$2,'character',$3,$4)",[id+'-source',owner,id,JSON.stringify(content)]);
  await f.db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status,age_rating,heat_seed) VALUES($1,$2,$3,'character',$4,$5,$6,'approved','general',500)",[id,owner,id+'-source',id,JSON.stringify(content),visibility]);
 }
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES($1,$2,'character','我的私人角色','{}')",[personalId,bob]);
 await request('GET','/catalog/works?view=card&sort=recommend&orientation=BG&tags='+encodeURIComponent('端点标签')+'&tags='+encodeURIComponent('第二标签'),undefined,{actor:'bob',verify:r=>assert.deepEqual(r.items.map(row=>row.id),[publicId])});
 // The API returns the seven most-used visible tags, not every fixture tag.
 // Compute an independent in-memory ranking from the restored public corpus;
 // a new tag used once need not outrank established local data.
 const blockedRows=(await f.db.query("SELECT account_id,target_id FROM product_relations WHERE kind='block' AND (account_id=$1 OR target_id=$1)",[bob])).rows;
 const blockedAuthors=new Set(blockedRows.map(row=>row.account_id===bob?row.target_id:row.account_id));
 const tagRows=(await f.db.query("SELECT p.account_id,p.catalog_card FROM shared_works p JOIN accounts a ON a.id=p.account_id WHERE p.kind='character' AND p.visibility='public' AND p.moderation_status='approved' AND a.product_status='active'")).rows;
 const tagCounts=new Map();
 for(const row of tagRows){
  if(blockedAuthors.has(row.account_id)||!Array.isArray(row.catalog_card?.tags))continue;
  const tags=new Set(row.catalog_card.tags.filter(value=>value!==null).map(value=>typeof value==='string'?value:JSON.stringify(value)));
  for(const tag of tags)if(tag.replace(/^ +| +$/g,'').length)tagCounts.set(tag,(tagCounts.get(tag)||0)+1);
 }
 const expectedTags=[...tagCounts].map(([tag,count])=>({tag,count})).sort((a,b)=>b.count-a.count||Buffer.compare(Buffer.from(a.tag),Buffer.from(b.tag))).slice(0,7);
 await request('GET','/catalog/tags?kind=character',undefined,{actor:'bob',verify:r=>assert.ok(JSON.stringify(r.items)===JSON.stringify(expectedTags),'Tag counts and top-seven ordering match the visible stored corpus')});
 await request('GET','/catalog/works/status?ids='+publicId+'&ids='+privateId+'&ids='+publicId+'&stats=1',undefined,{actor:'bob',verify:r=>{assert.deepEqual(r.items.map(row=>row.id),[publicId]);assert.equal(r.items[0].heat,500);}});
 await request('GET','/catalog/works/'+publicId+'/view',undefined,{actor:'bob',verify:r=>{assert.equal(r.publication.id,publicId);assert.equal(r.interaction.collected,false);}});
 await request('GET','/catalog/works/'+privateId+'/view',undefined,{actor:'bob',status:404,code:'not_found'});
 await request('GET','/catalog/works/'+publicId+'/interaction',undefined,{actor:'bob',verify:r=>{assert.equal(r.liked,false);assert.equal(r.counts.comments,0);}});
 await request('POST','/catalog/works/'+publicId+'/like',{liked:true},{actor:'bob',key:'catalog-like-once',verify:r=>{assert.equal(r.count,1);assert.equal(r.own_count,1);}});
 await request('POST','/catalog/works/'+publicId+'/like',{liked:true},{actor:'bob',key:'catalog-like-once',verify:r=>assert.equal(r.own_count,1)});
 await request('POST','/catalog/works/'+publicId+'/like',{liked:true},{actor:'bob',verify:r=>assert.equal(r.own_count,2)});
 await request('GET','/library/likes',undefined,{actor:'bob',verify:includesId(publicId)});
 const workComment=await request('POST','/catalog/works/'+publicId+'/comments',{text:'公开作品评论',mentions:[alice]},{actor:'bob',verify:r=>assert.equal(r.target_type,'publication')});
 await request('GET','/catalog/works/'+publicId+'/comments',undefined,{actor:'bob',verify:includesId(workComment.id)});
 // G1：回复、点赞与删除——点赞只计一次，他人不能删，本人删主评论后列表与计数同时去掉。
 const workReply=await request('POST','/catalog/works/'+publicId+'/comments',{text:'公开作品回复',parent_id:workComment.id},{actor:'alice',verify:r=>assert.equal(r.parent_id,workComment.id)});
 await request('POST','/catalog/works/'+publicId+'/comments/'+workComment.id+'/like',{},{actor:'alice',verify:r=>assert.deepEqual(r,{liked:true,like_count:1})});
 await request('POST','/catalog/works/'+publicId+'/comments/'+workComment.id+'/like',{},{actor:'alice',verify:r=>assert.deepEqual(r,{liked:true,like_count:1})});
 await request('DELETE','/catalog/works/'+publicId+'/comments/'+workComment.id+'/like',{},{actor:'alice',verify:r=>assert.deepEqual(r,{liked:false,like_count:0})});
 await request('DELETE','/catalog/works/'+publicId+'/comments/'+workComment.id,{},{actor:'alice',status:403,code:'forbidden'});
 await request('DELETE','/catalog/works/'+publicId+'/comments/'+workComment.id,{},{actor:'bob',verify:r=>assert.equal(r.deleted,true)});
 await request('GET','/catalog/works/'+publicId+'/comments',undefined,{actor:'bob',verify:r=>{excludesId(workComment.id)(r);excludesId(workReply.id)(r);}});
 const album=await request('POST','/library/albums',{name:'HTTP收藏夹',description:'测试'},{actor:'bob',key:'library-album-once',verify:r=>assert.equal(r.name,'HTTP收藏夹')});
 await request('POST','/library/albums',{name:'HTTP收藏夹',description:'测试'},{actor:'bob',key:'library-album-once',verify:r=>assert.equal(r.id,album.id)});
 await request('GET','/library/albums',undefined,{actor:'bob',verify:includesId(album.id)});
 await request('GET','/library/albums',undefined,{actor:'alice',verify:excludesId(album.id)});
 await request('PATCH','/library/albums/'+album.id,{name:'越权'}, {actor:'alice',status:404,code:'not_found'});
 await request('PATCH','/library/albums/'+album.id,{name:'HTTP收藏夹改名'}, {actor:'bob',verify:r=>assert.equal(r.name,'HTTP收藏夹改名')});
 const collection=await request('POST','/library/collections',{publication_id:publicId,album_id:album.id},{actor:'bob',key:'library-collection-once',verify:r=>assert.equal(r.publication_id,publicId)});
 await request('POST','/library/collections',{publication_id:publicId,album_id:album.id},{actor:'bob',key:'library-collection-once',verify:r=>assert.equal(r.id,collection.id)});
 await request('POST','/library/collections',{publication_id:publicId,album_id:album.id},{actor:'bob',verify:r=>assert.equal(r.id,collection.id)});
 await request('GET','/library/collections?album_id='+album.id,undefined,{actor:'bob',verify:r=>{assert.equal(r.items.length,1);assert.equal(r.items[0].available,true);}});
 await request('GET','/library/albums',undefined,{actor:'bob',verify:r=>assert.equal(r.items.find(row=>row.id===album.id).item_count,1)});
 await request('PATCH','/library/collections/'+collection.id,{album_id:null},{actor:'alice',status:404,code:'not_found'});
 await request('PATCH','/library/collections/'+collection.id,{album_id:null},{actor:'bob',verify:r=>assert.equal(r.album_id,null)});
 const privateCollection=await request('POST','/library/collections',{work_id:personalId},{actor:'bob',verify:r=>assert.equal(r.work_id,personalId)});
 await request('POST','/library/collections',{work_id:personalId},{actor:'alice',status:404,code:'not_found'});
 await request('POST','/library/history',{publication_id:publicId},{actor:'bob',key:'library-history-once',verify:r=>{assert.equal(r.counted,true);assert.equal(r.read_count,1);}});
 await request('POST','/library/history',{publication_id:publicId},{actor:'bob',key:'library-history-once',verify:r=>assert.equal(r.counted,true)});
 await request('POST','/library/history',{publication_id:publicId},{actor:'bob',verify:r=>{assert.equal(r.counted,false);assert.equal(r.read_count,1);}});
 await request('GET','/library/history',undefined,{actor:'bob',verify:includesId(publicId)});
 await request('GET','/authors/'+alice,undefined,{actor:'bob',verify:r=>{assert.equal(r.id,alice);assert.ok(r.publications.items.some(row=>row.id===publicId));}});
 await request('GET','/authors/'+alice+'?publications=0',undefined,{actor:'bob',verify:r=>assert.equal('publications' in r,false)});
 await request('GET','/catalog/works/'+publicId+'/interaction',undefined,{actor:'bob',verify:r=>{assert.equal(r.collected,true);assert.equal(r.own_count,2);assert.equal(r.read_count,1);assert.equal(r.counts.collections,1);}});
 // Removing an album must preserve its collections; a withdrawn work stays as
 // a masked placeholder without exposing immutable content to the collector.
 await request('PATCH','/library/collections/'+collection.id,{album_id:album.id},{actor:'bob',verify:r=>assert.equal(r.album_id,album.id)});
 await request('DELETE','/library/albums/'+album.id,{}, {actor:'bob',verify:r=>{assert.equal(r.deleted,true);assert.equal(r.collections_preserved,true);}});
 await request('GET','/library/collections',undefined,{actor:'bob',verify:r=>assert.equal(r.items.find(row=>row.id===collection.id).album_id,null)});
 await f.db.query("UPDATE shared_works SET visibility='private' WHERE id=$1",[publicId]);
 await request('GET','/library/collections',undefined,{actor:'bob',verify:r=>{const hidden=r.items.find(row=>row.id===collection.id);assert.equal(hidden.available,false);assert.equal(hidden.name,'内容已不可用');assert.deepEqual(hidden.content,{});}});
 await request('DELETE','/library/collections/'+collection.id,{}, {actor:'alice',status:404,code:'not_found'});
 await request('DELETE','/library/collections/'+collection.id,{}, {actor:'bob',verify:r=>assert.equal(r.deleted,true)});
 await request('DELETE','/library/collections/'+privateCollection.id,{}, {actor:'bob',verify:r=>assert.equal(r.deleted,true)});
 await request('GET','/library/collections',undefined,{actor:'bob',verify:r=>assert.equal(r.items.length,0)});


 if(f.databaseFixture?.mode==='restored-full-data'){
  const legacy=(await f.db.query("SELECT p.id FROM shared_works p JOIN accounts a ON a.id=p.account_id WHERE a.tenant_id NOT IN ('tenant-a','tenant-b') AND a.product_status='active' AND p.visibility='public' AND p.moderation_status='approved' ORDER BY p.id LIMIT 1")).rows[0];
  assert.ok(!!legacy,'Full local copy includes an existing public publication');
  const likeState=async()=> (await f.db.query("SELECT COALESCE(sum(like_count),0)::text AS total FROM product_likes WHERE target_type='publication' AND target_id=$1",[legacy.id])).rows[0].total;
  const before=await likeState();
  await request('POST','/catalog/works/'+legacy.id+'/like',{liked:true},{actor:'reader',status:403,code:'permission_denied'});
  assert.equal(await likeState(),before,'Read-only key cannot mutate existing-publication likes');
  const key='stored-publication-like-once';
  await request('POST','/catalog/works/'+legacy.id+'/like',{liked:true},{actor:'bob',key,verify:r=>assert.equal(r.own_count,1)});
  await request('POST','/catalog/works/'+legacy.id+'/like',{liked:true},{actor:'bob',key,verify:r=>assert.equal(r.own_count,1)});
  assert.equal(BigInt(await likeState()),BigInt(before)+1n,'Restored publication replay adds exactly one durable like');
  const restoredCollection=await request('POST','/library/collections',{publication_id:legacy.id},{actor:'bob',key:'stored-publication-collect-once',verify:r=>assert.ok(r.id)});
  await request('POST','/library/collections',{publication_id:legacy.id},{actor:'bob',key:'stored-publication-collect-once',verify:r=>assert.ok(r.id===restoredCollection.id,'Restored-publication collection replay uses one row')});
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM product_collections WHERE account_id=$1 AND publication_id=$2',[bob,legacy.id])).rows[0].n,1);
  await request('DELETE','/library/collections/'+restoredCollection.id,{}, {actor:'alice',status:404,code:'not_found'});
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM product_collections WHERE id=$1',[restoredCollection.id])).rows[0].n,1,'Rejected delete preserves restored-publication collection');
  await request('DELETE','/library/collections/'+restoredCollection.id,{}, {actor:'bob',verify:r=>assert.equal(r.deleted,true)});
 }
 // A real upgrade and auth handshake is exercised again for this run; the
 // durable event is generated through the actual Express message endpoint.
 const peer=await socketPeer(f.base.replace(/^http/,'ws')+'/api/v1/social/ws');t.after(()=>peer.socket.terminate());
 try{
  const current=await request('GET','/social/events?after=0&limit=100',undefined,{actor:'bob',verify:r=>assert.ok(r.items.length>0)});
  peer.send({type:'authenticate',api_key:f.token('bob'),after_seq:Number(current.next_cursor)});
  const ready=await peer.wait(frame=>frame.type==='session.ready');assert.equal(ready.protocol,'xinban.social.v1');
  const sent=await request('POST','/social/threads/'+direct.id+'/messages',{text:'WS实测事件'},{verify:r=>assert.ok(r.seq>2)});
  const event=await peer.wait(frame=>frame.type==='social.event'&&frame.payload?.message_id===sent.id);assert.ok(Number(event.seq)>Number(current.next_cursor));
  peer.send({type:'ping'});await peer.wait(frame=>frame.type==='pong');
  f.record({method:'WS',route:'/api/v1/social/ws',path:'/api/v1/social/ws',actor:'bob',expectedStatus:101,actualStatus:101,assertions:['protocol handshake','session.ready','HTTP-created durable event after cursor','ping/pong'],response:{protocol:ready.protocol,event_kind:event.kind},passed:true});
 }catch(error){f.record({method:'WS',route:'/api/v1/social/ws',actor:'bob',passed:false,failure:error.message});throw error;}finally{await peer.close();}
 const covered=new Set(f.report.filter(row=>row.passed&&row.actualStatus===200).map(row=>row.method+' '+row.route));
 assert.deepEqual(manifest.filter(row=>!covered.has(row.method+' '+row.path)),[],'All 43 routes have a successful business assertion');
});
