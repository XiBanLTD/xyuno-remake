import assert from 'node:assert/strict';
import {test} from 'node:test';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
import {PgCaseStore} from '../../src/data/cases/repository.js';
import {CaseService} from '../../src/business/cases/service.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';

test('review facets use the same tenant, union, intersection and pagination in live and archived lists', async t => {
  const {db,call} = await endpointFixture(t,'review-facets',{
    createTestDatabase: process.env.XYUNO_PILOT_LOCAL_PG === '1' ? localPilotDatabase : undefined,
  });
  await migrateCaseSchema(db);
  const cases = new CaseService(new PgCaseStore(db),async (_actor,_domain,ids) => ids.map(id => ({id})));
  const actor = {id:'tenant-a',role:'admin',tenant_id:'tenant-a'};
  const at = '2026-11-20T10:00:00Z';
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES ('facets-a','tenant-a','facets-a','{}'),('facets-b','tenant-b','facets-b','{}')");
  await db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES ('asset-local','facets-a','obj','ready',1,1,900)");
  for (const [id,status,visibility,account] of [
    ['a','pending','public','a'], ['b','approved','unlisted','a'], ['c','approved','public','a'],
    ['d','rejected','public','a'], ['e','approved','public','b'], ['f','pending','private','a'],
  ]) {
    const owner = 'facets-' + account;
    const content = id==='d' ? {imageId:'asset-local',backgroundImageId:'asset-local',cover:'https://unknown.jpg'} : {introduction:id.repeat(id.charCodeAt(0)-95)};
    const snapshot={content};
    if(id==='d') await db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES('asset-local','facets-a','publication','d')");
    await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility,status) VALUES ($1,$2,$1,$1,1,$5,$3,$4)",[id,owner,visibility,status,snapshot]);
    await cases.receive({event_id:'facet:'+id,domain:'review',case_id:id,attempt_id:id,tenant_id:'tenant-'+account,
      account_id:owner,status,version:'1',submitted_at:at,recorded_at:at,evidence:{id,status,requested_visibility:visibility,snapshot,assets:id==='d' ? [{id:'asset-local',bytes:900}] : []},outcome:{}});
  }
  await db.query("UPDATE business_archive.work_orders SET assignee='tenant-a' WHERE tenant_id='tenant-a'");
  const live = (query,expected=200) => call('GET','/admin/v1/product/reviews?'+new URLSearchParams(query),undefined,{actor:'dealer',status:expected});
  const archive = query => cases.read('review',undefined,{actor,query});
  for (const read of [live,archive]) {
    const query = {statuses:'pending,approved',visibilities:'public',limit:'1'};
    const first = await read(query);
    assert.deepEqual(first.items.map(row => row.id),['a'],read.name);
    const second = await read({...query,statuses:'approved,pending',cursor:first.next_cursor});
    assert.deepEqual(second.items.map(row => row.id),['c']);
    assert.equal(second.next_cursor,null);
    const both = await read({...query,visibilities:'unlisted,public',limit:'10'});
    assert.deepEqual(both.items.map(row => row.id),['a','b','c']);
    const all = await read({statuses:'all',limit:'10'});
    assert.deepEqual(all.items.map(row => row.id),['a','b','c','d']);
    for(const [field,ids] of [['structured_bytes',['d','c','b','a']],['total_known_bytes',['d','c','b','a']],['referenced_asset_bytes',['d','c','b','a']]]) {
      let cursor='';
      for(const expected of ids) {
        const result=await read({sort:field+':desc',limit:'1',cursor});
        assert.deepEqual(result.items.map(row=>row.id),[expected],read.name+'/'+field);
        if(expected==='d') {
          assert.equal(result.items[0].size_summary.referenced_asset_bytes,'900');
          assert.equal(result.items[0].size_summary.unknown_asset_count,1);
        }
        assert.equal(result.size_summary.item_count,1);
        cursor=result.next_cursor;
      }
      assert.equal(cursor,null);
    }
    const changed = {...query,visibilities:'unlisted',cursor:first.next_cursor};
    if (read===live) await live(changed,400);
    else await assert.rejects(read(changed),{code:'invalid_pagination'});
  }
  for (const [resource,statuses] of Object.entries({
    publications:'published,withdrawn', creators:'approved,rejected', tickets:'open,answered', reports:'open,resolved',
    participations:'pending,approved', earnings:'ready,settled', withdrawals:'pending,completed',
  })) {
    const result = await call('GET','/admin/v1/product/'+resource+'?'+new URLSearchParams({statuses}),undefined,{actor:'dealer'});
    assert.ok(Array.isArray(result.items),resource);
  }
  // The largest publication is outside the first measurement batch by ID.
  await db.query(`INSERT INTO shared_works(id,account_id,kind,name,visibility,moderation_status,age_rating,content)
    SELECT 'pub-'||lpad(n::text,3,'0'),'facets-a','character','排序作品','public','approved',
      CASE WHEN n=101 THEN 'adult' ELSE 'general' END,
      CASE WHEN n=101 THEN '{"imageId":"asset-local","backgroundImageId":"asset-local","cover":"https://missing"}'::jsonb ELSE '{}'::jsonb END
    FROM generate_series(1,101) n`);
  await db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES('asset-local','facets-a','publication','pub-101')");
  const publications=query=>call('GET','/admin/v1/product/publications?'+new URLSearchParams(query),undefined,{actor:'dealer'});
  for(const field of ['structured_bytes','total_known_bytes','referenced_asset_bytes']) {
    const params={sort:field+':desc',filter_age_rating:'general,adult',limit:'1'};
    const first=await publications(params);
    assert.equal(first.items[0].id,'pub-101');
    assert.equal(first.items[0].size_summary.referenced_asset_bytes,'900');
    assert.equal(first.size_summary.unknown_reference_count,1);
    const next=await publications({...params,cursor:first.next_cursor});
    assert.equal(next.items[0].id,'pub-100');
    assert.equal(next.size_summary.referenced_asset_bytes,'0');
    const rated=await publications({...params,filter_age_rating:'general'});
    assert.equal(rated.items[0].id,'pub-100');
  }
  await db.query(`INSERT INTO product_catalog(id,tenant_id,name,kind,price,enabled) VALUES
    ('credits','tenant-a','credits','credits',3,true),('membership','tenant-a','membership','membership',7,false),
    ('decoration','tenant-a','decoration','decoration',8,true),('foreign','tenant-b','credit','credits',1,true);
    INSERT INTO product_tickets(id,account_id,subject,operator_read_at) VALUES ('read','facets-a','read',now()),('unread','facets-a','unread',NULL);
    INSERT INTO product_reports(id,account_id,target_type,target_id,target_account_id,reason) VALUES
      ('rp','facets-a','post','post','facets-a','reason'),('ra','facets-a','account','facets-b','facets-a','reason')`);
  const filtered=async(resource,query)=> (await call('GET','/admin/v1/product/'+resource+'?'+new URLSearchParams(query),undefined,{actor:'dealer'})).items.map(row=>row.id);
  assert.deepEqual(await filtered('catalog',{filter_enabled:'true',filter_kind:'credits,membership'}),['credits']);
  assert.deepEqual(await filtered('tickets',{filter_is_read:'false'}),['unread']);
  assert.deepEqual(await filtered('reports',{filter_target_type:'post,message'}),['rp']);
  await live({statuses:'bad'},400);
  await live({visibilities:'private'},400);
  await assert.rejects(archive({visibilities:'private'}),{code:'invalid_filter'});
});
