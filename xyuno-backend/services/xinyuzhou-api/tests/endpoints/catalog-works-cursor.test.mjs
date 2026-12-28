import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
// Q11（D3 用户 2026-12-28 授权）：catalog/works 用基于排序值与 id 的游标翻页，翻页期间有新作品进入榜首也不重复、不遗漏。
// 旧实现按 OFFSET 翻页，新作品进榜首会把已返回的作品挤到下一页造成重复。
const ids=value=>value.items.map(item=>item.id);
test('catalog/works 游标翻页：四种排序在翻页期间插入新作品也不重不漏',async t=>{
 const f=await endpointFixture(t,'catalog_works_cursor');
 const alice=(await f.account('alice')).account_id;await f.account('bob');const carol=(await f.account('carol')).account_id;
 const get=(path,expect={})=>f.call('GET',path,undefined,{actor:'bob',...expect});
 // 更新时间含微秒；w3、w4 更新时间相同，w5、w6 点赞与热度相同，用来覆盖 id 兜底排序。
 const works=[
  ['w1','2026-01-01 00:00:01.123456+00',0,0,500],['w2','2026-01-01 00:00:02.000001+00',2,1,500],['w3','2026-01-01 00:00:03.000000+00',1,3,300],
  ['w4','2026-01-01 00:00:03.000000+00',1,3,300],['w5','2026-01-01 00:00:04.999999+00',5,0,800],['w6','2026-01-01 00:00:05.100000+00',5,0,800],['w7','2026-01-01 00:00:06.000000+00',0,9,100],
 ];
 const insert=async([id,at,likes,reads,seed])=>{
  await f.db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,age_rating,created_at,updated_at,published_at,read_count,heat_seed) VALUES($1,$2,'character',$1,'{}','public','approved','general',$3,$3,$3,$4,$5)",[id,alice,at,reads,seed]);
  if(likes>0)await f.db.query("INSERT INTO product_likes(account_id,target_type,target_id,like_count) VALUES($1,'publication',$2,$3)",[carol,id,likes]);
 };
 for(const work of works)await insert(work);
 const walk=async(sort,between)=>{
  const seen=[];let cursor='';
  for(let guard=0;guard<20;guard++){
   const page=await get('/api/v1/catalog/works?view=card&limit=2&sort='+sort+(cursor?'&cursor='+encodeURIComponent(cursor):''));
   seen.push(...ids(page));
   assert.equal(page.items.every(item=>!('cursor_k1' in item)&&!('cursor_k2' in item)),true,'内部游标列不外露');
   if(page.next_cursor===null)break;
   cursor=page.next_cursor;assert.match(cursor,/^c\./);
   if(guard===0)await between();
  }
  return seen;
 };
 for(const sort of ['new','popular','recommend','published']){
  const reference=ids(await get('/api/v1/catalog/works?view=card&limit=100&sort='+sort));
  assert.equal(reference.length,7,sort);
  // 独立计算期望顺序：与旧 ORDER BY 一致。
  const rows=new Map(works.map(w=>[w[0],w]));
  const key=id=>{const [,at,likes,reads,seed]=rows.get(id);return {at,likes,heat:(likes+reads)*100+seed};};
  const expected=[...rows.keys()].sort((a,b)=>{const x=key(a),y=key(b);
   const byTime=y.at<x.at?-1:y.at>x.at?1:0;
   const primary=sort==='popular'?y.likes-x.likes:sort==='recommend'?y.heat-x.heat:0;
   return primary||byTime||(a<b?-1:a>b?1:0);});
  assert.deepEqual(reference,expected,sort+' 顺序');
  const seen=await walk(sort,async()=>{
   // 翻页期间一个更新、更热的新作品进入榜首：offset 翻页会让第二页重复出现已返回作品。
   const name='wnew-'+sort;
   await insert([name,'2026-01-01 00:00:09.000000+00',9,9,999]);
  });
  assert.deepEqual(seen,reference,sort+' 翻页期间新增作品后：不重复、不遗漏');
  await f.db.query("DELETE FROM product_likes WHERE target_id=$1",['wnew-'+sort]);await f.db.query("DELETE FROM shared_works WHERE id=$1",['wnew-'+sort]);
 }
 await t.test('旧偏移游标与篡改游标返回 400，起始游标 0 与空值仍是第一页',async()=>{
  const first=ids(await get('/api/v1/catalog/works?limit=2'));
  assert.deepEqual(ids(await get('/api/v1/catalog/works?limit=2&cursor=0')),first);
  assert.deepEqual(ids(await get('/api/v1/catalog/works?limit=2&cursor=')),first);
  for(const bad of ['2','100000','abc','1e3','c.','c.!!!','c.'+Buffer.from('[]').toString('base64url'),'c.'+Buffer.from(JSON.stringify(['new','x',null,'w1'])).toString('base64url')])
   await get('/api/v1/catalog/works?limit=2&cursor='+encodeURIComponent(bad),{status:400,code:'invalid_pagination'});
  // 游标属于生成它的排序方式。
  const page=await get('/api/v1/catalog/works?limit=2&sort=recommend');
  await get('/api/v1/catalog/works?limit=2&sort=new&cursor='+encodeURIComponent(page.next_cursor),{status:400,code:'invalid_pagination'});
  await get('/api/v1/catalog/works?cursor='+'c'.repeat(513),{status:400,code:'invalid_pagination'});
 });
});
