import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';

test('customer ordering uses the full tenant list and a direction-specific cursor', async t => {
    const { db, call } = await endpointFixture(t, 'customerorder', {
        createTestDatabase: process.env.XYUNO_PILOT_LOCAL_PG === '1' ? localPilotDatabase : undefined,
    });
    await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,created_at) VALUES
        ('a','tenant-a','a','{"name":"Z"}','2026-01-03'),
        ('b','tenant-a','b','{"name":"A"}','2026-01-02'),
        ('c','tenant-a','c','{"name":"A"}','2026-01-01'),
        ('other','tenant-b','other','{"name":"A"}','2026-01-04');
        UPDATE accounts SET product_status='suspended', registration_source='xiaohongshu' WHERE id='b';
        INSERT INTO account_management(account_id,is_beta,created_by_admin) VALUES ('c',true,true);
        INSERT INTO account_activity(account_id,total_ms,last_active_at) VALUES ('b',20,'2026-02-01T12:13:14.123456Z')`);
    const faceted=await call('GET','/admin/v1/product/accounts?status=active,suspended&beta=true,false&sources=admin,xiaohongshu&limit=1',undefined,{actor:'dealer'});
    assert.equal(faceted.total,2);
    assert.deepEqual(faceted.items.map(row=>row.id),['b']);
    const remaining=await call('GET','/admin/v1/product/accounts?status=active,suspended&beta=true,false&sources=admin,xiaohongshu&limit=1&cursor='+faceted.next_cursor,undefined,{actor:'dealer'});
    assert.deepEqual(remaining.items.map(row=>row.id),['c']);
    const numbered=(query,status=200)=>call('GET','/admin/v1/product/accounts?'+new URLSearchParams(query),undefined,{actor:'dealer',status});
    const third=await numbered({page:'3',limit:'1',sort:'name:asc'});
    assert.equal(third.page,3);
    assert.equal(third.total,3);
    assert.deepEqual(third.items.map(row=>row.id),['a']);
    const clamped=await numbered({page:'999',limit:'1',sources:'admin,xiaohongshu',sort:'name:asc'});
    assert.equal(clamped.page,2);
    assert.deepEqual(clamped.items.map(row=>row.id),['c']);
    const empty=await numbered({page:'3',q:'absent'});
    assert.deepEqual([empty.total,empty.page,empty.items],[0,1,[]]);
    for(const page of ['0','-1','1.5','nan']) await numbered({page},400);
    await numbered({page:'2',limit:'1',cursor:faceted.next_cursor},400);
    const read = (sort, cursor = '', status = 200) => call('GET', '/admin/v1/product/accounts?' +
        new URLSearchParams({ sort, limit: '1', cursor }), undefined, { actor: 'dealer', status });
    for (const [sort, expected] of [
        ['', ['a','b','c']], ['name:asc', ['b','c','a']], ['name:desc', ['a','c','b']],
        ['online_ms:desc', ['b','c','a']], ['online_ms:asc', ['a','c','b']],
        ['is_beta:asc', ['a','b','c']], ['is_beta:desc', ['c','b','a']],
        ['product_status:asc', ['a','c','b']], ['product_status:desc', ['b','c','a']],
        ['registration_source:asc', ['a','c','b']], ['registration_source:desc', ['b','c','a']],
        ['last_active_at:asc', ['b','a','c']], ['last_active_at:desc', ['b','c','a']],
    ]) {
        let cursor = '';
        for (const id of expected) {
            const page = await read(sort, cursor);
            assert.deepEqual(page.items.map(row => row.id), [id], sort);
            assert.equal(page.total, 3);
            cursor = page.next_cursor;
        }
        assert.equal(cursor, null);
    }
    await db.query(`INSERT INTO content_measurements(category,entity_id,owner_id,structured_bytes,dimension)
        VALUES ('personal_works','w-a','a',9007199254740992,'story'),
               ('personal_works','w-b','b',9007199254740992,'story'),
               ('personal_works','w-c','c',9007199254740992,'story');
        INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES
        ('file-a','a','file-a','ready',1,1,1),
        ('pending','c','pending','pending',1,1,100),
        ('file-other','other','file-other','ready',1,1,1)`);
    for (const [direction, expected] of [['asc',['b','c','a']], ['desc',['a','c','b']]]) {
        let cursor = '';
        for (const id of expected) {
            const page = await read('used_data_bytes:'+direction, cursor);
            assert.deepEqual(page.items.map(row => [row.id,row.used_data_bytes]),
                [[id, id === 'a' ? '9007199254740993' : '9007199254740992']]);
            assert.equal(page.total,3);
            cursor = page.next_cursor;
        }
        assert.equal(cursor,null);
    }
    const sizePage = await read('used_data_bytes:asc');
    await read('used_data_bytes:desc',sizePage.next_cursor,400);
    const invalidSize = Buffer.from(JSON.stringify(['1.5','a','used_data_bytes:asc'])).toString('base64url');
    await read('used_data_bytes:asc',invalidSize,400);
    await db.query("UPDATE content_measurement_backfills SET ready=false WHERE category='personal_works'");
    let pendingCursor = '';
    for (const id of ['a','b','c']) {
        const page = await read('used_data_bytes:asc', pendingCursor);
        assert.deepEqual(page.items.map(row => [row.id,row.used_data_bytes]),[[id,null]]);
        pendingCursor = page.next_cursor;
    }
    assert.equal(pendingCursor,null);
    const first = await read('name:asc');
    await read('name:desc', first.next_cursor, 400);
    await read('', first.next_cursor, 400);
    await read('unknown:asc', '', 400);
});
