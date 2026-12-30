import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
import {Database} from '../../src/data/database.js';
import {applyMigrations} from '../../src/data/migrations/runner.js';
import {componentMigrations} from '../../src/data/migrations/manifest.js';
// Batch 4 (G1): replies, comment likes, hiding a whole thread when its main comment goes, newest-first pages, and counts that follow visibility.
const ids=['author','ann','bob','cat','dan'];
async function setup(t,schema='work_comments'){
 const f=await adminFixture(t,{schema});
 for(const id of ids)await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,'tenant',$2,$3)",[id,'dev-'+id,JSON.stringify({name:id==='author'?'作者':id})]);
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('src','author','character','源','{}')");
 await f.db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status,age_rating) VALUES('pub','author','src','character','作品','{}','public','approved','general'),('priv','author','src','character','私有','{}','private','approved','general')");
 const account=id=>({id,tenant_id:'tenant',upstream_user_id:'dev-'+id,display:{name:id},grants:['chat:text'],credential:'x'});
 let n=0;
 const call=(id,method,path,body={})=>f.product.handle({account:account(id),method,path:'/api/v1'+path.split('?')[0],url:new URL('http://local/api/v1'+path),body,requestId:method==='GET'?undefined:'comment-req-'+(++n)});
 return {...f,call};
}
const list=(f,id,query='')=>f.call(id,'GET','/catalog/works/pub/comments'+(query?'?'+query:''));
test('a reply answers a main comment, a like counts once, and the counts follow what the viewer can see',async t=>{
 const f=await setup(t);
 const first=await f.call('ann','POST','/catalog/works/pub/comments',{text:'第一条'});
 assert.equal(first.comment_id,first.id);assert.equal(first.parent_id,null);
 const reply=await f.call('bob','POST','/catalog/works/pub/comments',{text:'回复',parent_id:first.id,mentioned_account_id:'ann'});
 assert.equal(reply.parent_id,first.id);
 await t.test('a reply to a reply, an unknown parent and a mention of someone outside the discussion are refused',async()=>{
  await assert.rejects(f.call('cat','POST','/catalog/works/pub/comments',{text:'x',parent_id:reply.id}),{code:'invalid_parent'});
  await assert.rejects(f.call('cat','POST','/catalog/works/pub/comments',{text:'x',parent_id:'comment_nope'}),{code:'not_found'});
  await assert.rejects(f.call('cat','POST','/catalog/works/pub/comments',{text:'x',mentioned_account_id:'dan'}),{code:'not_found'});
  await assert.rejects(f.call('cat','POST','/catalog/works/pub/comments',{text:'x',mentioned_account_id:'ann',mentions:['ann']}),{code:'invalid_mentions'});
 });
 await t.test('main comments and replies are listed apart, with the original fields kept and the new ones added',async()=>{
  const roots=await list(f,'cat');
  assert.deepEqual(roots.items.map(i=>i.id),[first.id]);
  const row=roots.items[0];
  assert.deepEqual([row.text,row.body,row.author_name,row.nickname,row.replies,row.like_count,row.liked,row.can_delete,row.is_author],['第一条','第一条','ann','ann',1,0,false,false,false]);
  assert.equal(roots.total,2,'the total counts main comments and replies');
  const replies=await list(f,'cat','parent='+first.id);
  assert.deepEqual(replies.items.map(i=>i.id),[reply.id]);
  assert.equal(replies.items[0].mentioned_nickname,'ann');assert.equal(replies.items[0].parent_excerpt.body,'第一条');
  assert.equal((await list(f,'cat','focus='+reply.id)).items[0].id,reply.id);
  await assert.rejects(list(f,'cat','focus=comment_nope'),{code:'not_found'});
 });
 await t.test('the author of a comment is told about replies and mentions, and about likes once',async()=>{
  const kinds=async who=>(await f.db.query("SELECT kind,payload FROM product_events WHERE account_id=$1 ORDER BY seq",[who])).rows;
  assert.deepEqual((await kinds('ann')).map(e=>e.kind),['mention'],'ann owns nothing, she is only mentioned in the reply');
  assert.equal((await kinds('ann'))[0].payload.parent_id,first.id);
  assert.deepEqual((await kinds('author')).map(e=>e.kind),['comment','comment'],'the work owner hears about both comments');
  const liked=await f.call('bob','POST',`/catalog/works/pub/comments/${first.id}/like`);
  assert.deepEqual(liked,{liked:true,like_count:1});
  assert.deepEqual(await f.call('bob','POST',`/catalog/works/pub/comments/${first.id}/like`),{liked:true,like_count:1},'the same like is not counted twice');
  assert.equal((await kinds('ann')).filter(e=>e.kind==='comment_like').length,1,'and does not notify twice');
  assert.equal((await list(f,'bob')).items[0].liked,true);assert.equal((await list(f,'cat')).items[0].liked,false);
  assert.deepEqual(await f.call('bob','DELETE',`/catalog/works/pub/comments/${first.id}/like`),{liked:false,like_count:0});
  assert.deepEqual(await f.call('bob','DELETE',`/catalog/works/pub/comments/${first.id}/like`),{liked:false,like_count:0},'taking it back twice is harmless');
  await f.call('ann','POST',`/catalog/works/pub/comments/${first.id}/like`);
  assert.equal((await kinds('ann')).filter(e=>e.kind==='comment_like').length,1,'liking your own comment tells nobody');
 });
 await t.test('twenty simultaneous likes by one account leave one row',async()=>{
  await Promise.all(Array.from({length:20},()=>f.call('cat','POST',`/catalog/works/pub/comments/${first.id}/like`)));
  assert.equal(await f.count("SELECT count(*) n FROM product_comment_likes WHERE comment_id=$1 AND account_id='cat'",[first.id]),1);
 });
 await t.test('only the author may delete, and deleting the main comment takes its replies out of the list and the counts',async()=>{
  await assert.rejects(f.call('bob','DELETE',`/catalog/works/pub/comments/${first.id}`),{code:'forbidden'});
  assert.deepEqual(await f.call('ann','DELETE',`/catalog/works/pub/comments/${first.id}`),{id:first.id,deleted:true});
  const after=await list(f,'cat');
  assert.deepEqual([after.items.length,after.total],[0,0],'neither the main comment nor its reply is counted');
  assert.deepEqual((await list(f,'cat','parent='+first.id)).items,[],'a reply under a deleted main comment is not listed');
  assert.equal(await f.count("SELECT count(*) n FROM product_comments WHERE id=$1 AND status='active'",[reply.id]),1,'the reply row itself is not erased');
  await assert.rejects(f.call('bob','DELETE',`/catalog/works/pub/comments/${reply.id}`),{code:'not_found'},'a reply cannot be reached through a deleted main comment');
  await assert.rejects(f.call('bob','POST',`/catalog/works/pub/comments/${reply.id}/like`),{code:'not_found'});
 });
});
test('visibility is judged before paging and counting: blocked and deactivated authors drop out',async t=>{
 const f=await setup(t,'work_comments_visibility');
 const a=await f.call('ann','POST','/catalog/works/pub/comments',{text:'ann'});
 const b=await f.call('bob','POST','/catalog/works/pub/comments',{text:'bob'});
 await f.call('cat','POST','/catalog/works/pub/comments',{text:'reply to bob',parent_id:b.id});
 assert.equal((await list(f,'dan')).total,3);
 await f.call('dan','POST','/social/relations',{target_id:'bob',kind:'block'});
 const seen=await list(f,'dan');
 assert.deepEqual([seen.items.map(i=>i.id),seen.total],[[a.id],1],'a blocked author and the replies under them are gone for the blocker only');
 assert.equal((await list(f,'ann')).total,3);
 const card=await f.call('dan','GET','/catalog/works?view=card');
 assert.equal(card.items.find(i=>i.id==='pub').comment_count,1,'the work card counts the same comments');
 assert.equal((await f.call('dan','GET','/catalog/works/pub/interaction')).counts.comments,1);
 await f.db.query("UPDATE accounts SET product_status='deactivated' WHERE id='ann'");
 assert.equal((await list(f,'cat')).total,2);
 await assert.rejects(f.call('dan','POST','/catalog/works/pub/comments',{text:'x',parent_id:b.id}),{code:'not_found'},'a blocked main comment cannot be answered');
 await assert.rejects(f.call('dan','GET','/catalog/works/priv/comments'),{code:'not_found'},'a private work is not readable by others');
});
test('pages run newest first by creation time, whatever the random ids say, and walk the list once',async t=>{
 const f=await setup(t,'work_comments_order');
 const base=Date.parse('2026-12-01T00:00:00Z');
 const made=[];
 for(let i=0;i<45;i++){
  const c=await f.call('ann','POST','/catalog/works/pub/comments',{text:'c'+i});
  await f.db.query("UPDATE product_comments SET created_at=$2::timestamptz WHERE id=$1",[c.id,new Date(base+Math.floor(i/3)*1000+(i%3)*0).toISOString().replace('Z','')+String(100+i)+'+00']);
  made.push(c.id);
 }
 const seen=[];let cursor='',pages=0;
 do{
  const page=await list(f,'bob','limit=10'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
  seen.push(...page.items.map(i=>i.text));cursor=page.next_cursor??'';pages++;
  if(pages===2)await f.call('cat','POST','/catalog/works/pub/comments',{text:'late'}); // a comment arriving mid-way must not shift the next page
 }while(cursor);
 assert.equal(pages,5);
 assert.deepEqual(seen,[...Array.from({length:45},(_,i)=>'c'+i)].sort((x,y)=>{const t=i=>Number(i.slice(1));return t(y)-t(x);}),'newest by time first, ties by id, nothing repeated or missed');
 assert.equal(new Set(seen).size,45);
 await assert.rejects(list(f,'bob','cursor=comment_abc'),{code:'invalid_pagination'},'a cursor of the old form is refused');
 await assert.rejects(list(f,'bob','cursor='+Buffer.from('["x","y"]').toString('base64url')),{code:'invalid_pagination'});
});
test('product v23 upgrades a populated v22 schema without touching a row, and an empty one',async t=>{
 const f=await setup(t,'work_comments_up');
 const versions=componentMigrations('product',f.db.schema);
 assert.equal(versions.some(v=>v.version===23),true);
 const other=new Database(f.db.pool.options,'work_comments_old');
 t.after(()=>other.close());
 await other.migrate();
 await other.transaction(c=>applyMigrations(c,other.schema,versions.slice(0,22)));
 await assert.rejects(other.query('SELECT parent_id FROM product_comments'),/parent_id/,'before v23 there is no reply column');
 await other.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a','t','u','{}')");
 await other.query("INSERT INTO product_comments(id,account_id,target_type,target_id,text) VALUES('old-1','a','publication','p','旧评论'),('old-2','a','post','q','动态')");
 const before=(await other.query('SELECT id,account_id,target_type,target_id,text,mentions,status,created_at FROM product_comments ORDER BY id')).rows;
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
 assert.deepEqual((await other.query('SELECT id,account_id,target_type,target_id,text,mentions,status,created_at FROM product_comments ORDER BY id')).rows,before);
 assert.deepEqual((await other.query('SELECT parent_id FROM product_comments')).rows.map(r=>r.parent_id),[null,null],'existing comments stay main comments');
 await other.transaction(c=>applyMigrations(c,other.schema,versions));
});
test('deactivating an account erases its comments and takes back the likes it gave',async t=>{
 const f=await setup(t,'work_comments_erase');
 const a=await f.call('ann','POST','/catalog/works/pub/comments',{text:'ann'});
 const b=await f.call('bob','POST','/catalog/works/pub/comments',{text:'bob'});
 await f.call('bob','POST',`/catalog/works/pub/comments/${a.id}/like`);
 await f.call('ann','POST',`/catalog/works/pub/comments/${b.id}/like`);
 await f.call('bob','POST','/account/deactivation',{confirmation:'DELETE'});
 assert.equal(await f.count("SELECT count(*) n FROM product_comment_likes WHERE account_id='bob'"),0,'the likes bob gave are gone');
 assert.equal(await f.count("SELECT count(*) n FROM product_comment_likes WHERE account_id='ann'"),1,'the like ann gave is not bob’s to take');
 assert.equal((await f.db.query("SELECT text,status FROM product_comments WHERE id=$1",[b.id])).rows[0].status,'deleted');
 assert.equal((await list(f,'cat')).items.length,1);
});
