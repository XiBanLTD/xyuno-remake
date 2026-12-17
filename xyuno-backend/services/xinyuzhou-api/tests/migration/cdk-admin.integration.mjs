import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Database } from '../../src/data/database.js';
import { PgProductCoreUnitOfWork } from '../../src/data/repositories/product-core.js';
import { PgAdminOperationsRepository } from '../../src/data/repositories/product-operations-admin.js';
import { ProductCore } from '../../src/business/product/core.js';
import { adminOperationMethods } from '../../src/runtime/product-operations-admin.js';
import { commerceMethods } from '../../src/runtime/product-commerce.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('CDK administration keeps scoped metadata and claim history and serializes revoke with redemption', async t => {
    const pg = temporaryPostgres(), db = new Database(pg.config, 'cdk_admin');
    t.after(async () => { await db.close(); pg.close(); });
    await db.migrate();
    await new ProductCore(new PgProductCoreUnitOfWork(db), 'cdk_admin_events').migrate();
    await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES
        ('member-a','tenant-a','member-a','{}'),('member-b','tenant-a','member-b','{}'),('member-c','tenant-b','member-c','{}')`);
    await db.query('CREATE TABLE cdk_test_credits(account text, operation text, amount bigint, PRIMARY KEY(account,operation))');
    const actor = {id:'operator-a',role:'admin',tenant_id:'tenant-a'};
    const outsider = {id:'operator-b',role:'dealer',tenant_id:'tenant-b'};
    const root = {id:'root',role:'superadmin'};
    const host = {...adminOperationMethods,db};
    let n=0;
    const call = (path='',{who=actor,query={},method='GET',body={},key='cdk-test-'+(++n)}={}) => host.adminHandle({
        actor:who,method,path:'/admin/v1/product/cdk'+path,
        url:new URL('http://local/?'+new URLSearchParams(query)),body,requestId:key,
    });
    const create = (body, options) => call('',{method:'POST',body,...options});
    const revoke = (id, options) => call('/'+id+'/revoke',{method:'POST',...options});
    const claims = (id, options) => call('/'+id+'/claims',options);
    let onCredit;
    const commerce={...commerceMethods,billing:{
        async credit(account,{client,operationId,amount}) {
            if (onCredit) await onCredit();
            await client.query('INSERT INTO cdk_test_credits VALUES($1,$2,$3)',[account.id,operationId,amount]);
        },
    }};
    const redeem = (code,account='member-a',tenant='tenant-a') => db.transaction(client =>
        commerce.cdkRedeem(client,{account:{id:account,tenant_id:tenant},body:{code}}));

    const body={amount:250,max_uses:2,quantity:3,expires_at:'2099-01-02T00:00:00.000Z'};
    const batch=await create(body,{key:'cdk-create-batch'});
    assert.equal(batch.items.length,3);
    assert.equal(new Set(batch.items.map(row=>row.code)).size,3);
    assert.equal(new Set(batch.items.map(row=>row.id)).size,3);
    for(const row of batch.items) {
        assert.equal(row.batch_id,batch.batch_id);
        assert.equal(row.created_by,actor.id);
        assert.equal(row.amount,'250');
        assert.match(row.code,/^[a-f0-9]{36}$/);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(await create(body,{key:'cdk-create-batch'}))),JSON.parse(JSON.stringify(batch)));
    await assert.rejects(create({...body,quantity:2},{key:'cdk-create-batch'}),{code:'idempotency_conflict'});
    await assert.rejects(create({...body,quantity:101}),{code:'invalid_amount'});
    const global=await create({amount:100},{who:root});
    assert.equal(global.tenant_id,'*');
    assert.equal(global.mode,'sandbox');
    assert.deepEqual((await call('',{who:outsider})).items,[]);
    await assert.rejects(call('/export',{who:outsider,query:{tenant_id:'tenant-a'}}),{code:'permission_denied'});
    await assert.rejects(claims(batch.items[0].id,{who:outsider}),{code:'not_found'});
    await assert.rejects(revoke(batch.items[0].id,{who:outsider}),{code:'not_found'});
    assert.deepEqual((await call('',{who:root,query:{tenant_id:'*'}})).items.map(row=>row.id),[global.id]);
    await assert.rejects(call('',{query:{cursor:'bad'}}),{code:'invalid_pagination'});
    await assert.rejects(call('',{query:{created_from:'2026-02-30T00:00:00Z'}}),{code:'invalid_field'});

    const ids=batch.items.map(row=>row.id);
    await db.query(`UPDATE product_cdk SET created_at=CASE id
        WHEN $1 THEN '2026-01-01 00:00:00.000003Z'::timestamptz
        WHEN $2 THEN '2026-01-01 00:00:00.000002Z'::timestamptz
        WHEN $3 THEN '2026-01-01 00:00:00.000001Z'::timestamptz END WHERE id IN ($1,$2,$3)`,ids);
    const filters={batch_id:batch.batch_id,status:'active',created_from:'2026-01-01T00:00:00Z',
        created_to:'2026-01-02T00:00:00Z',expires_from:'2099-01-02T00:00:00Z',expires_to:'2099-01-03T00:00:00Z',limit:1};
    const collected=[];
    for(let cursor='';;) {
        const page=await call('/export',{query:{...filters,cursor}});
        assert.equal(page.items.length,1);
        const [row]=page.items;
        assert.equal('code' in row,false);
        assert.equal('code_hash' in row,false);
        collected.push(row.id);
        if(!page.next_cursor) break;
        assert.ok(collected.length<3,'export cursor must progress');
        cursor=page.next_cursor;
    }
    assert.deepEqual(collected,ids);
    assert.deepEqual((await call('',{query:{...filters,expires_from:'2099-01-02T00:00:01Z'}})).items,[]);

    async function waitForBlockedQuery(fragment) {
        for (let attempt=0; attempt<100; attempt++) {
            const {rows} = await db.query(`SELECT 1 FROM pg_stat_activity
                WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE $1`,['%'+fragment+'%']);
            if (rows.length) return;
            await delay(10);
        }
        assert.fail('Competing CDK statement did not wait on the row lock: '+fragment);
    }

    // A claimant holding the row lock can finish before a competing operator revoke.
    const started=Promise.withResolvers(), finish=Promise.withResolvers();
    onCredit=async()=>{started.resolve();await finish.promise;};
    const first=batch.items[0];
    const claim=redeem(first.code);
    await Promise.race([started.promise,claim]);
    const revoked=revoke(first.id,{key:'cdk-revoke-first'});
    try { await waitForBlockedQuery('UPDATE product_cdk'); }
    finally { finish.resolve(); }
    assert.equal((await claim).redeemed,true);
    const record=await revoked;
    assert.equal(record.status,'revoked');
    assert.equal(record.revoked_by,actor.id);
    assert.equal(record.uses,1);
    assert.deepEqual(JSON.parse(JSON.stringify(record)),JSON.parse(JSON.stringify(await revoke(first.id,{key:'cdk-revoke-first'}))));
    assert.equal(String((await revoke(first.id)).revoked_at),String(record.revoked_at));
    assert.equal((await redeem(first.code)).replay,true);
    await assert.rejects(redeem(first.code,'member-b'),{code:'cdk_unavailable'});
    assert.deepEqual((await claims(first.id)).items.map(row=>[row.account_id,row.amount]),[['member-a','250']]);

    // A revoke holding the row lock denies a concurrent fresh claim once committed.
    const next=batch.items[1], marked=Promise.withResolvers(), commit=Promise.withResolvers();
    const writer=db.transaction(async client=>{
        const row=await new PgAdminOperationsRepository(client).revokeCdk(next.id,actor.tenant_id,actor.id);
        marked.resolve();
        await commit.promise;
        return row;
    });
    await Promise.race([marked.promise,writer]);
    const rejected=assert.rejects(redeem(next.code,'member-b'),{code:'cdk_unavailable'});
    try { await waitForBlockedQuery('for update'); }
    finally { commit.resolve(); }
    assert.equal((await writer).uses,0);
    await rejected;
    assert.deepEqual((await claims(next.id)).items,[]);

    const last=batch.items[2];
    await redeem(last.code);
    await redeem(last.code,'member-b');
    const claimPage=await claims(last.id,{query:{limit:1}});
    const lastClaim=await claims(last.id,{query:{limit:1,cursor:claimPage.next_cursor}});
    assert.deepEqual(new Set([...claimPage.items,...lastClaim.items].map(row=>row.account_id)),new Set(['member-a','member-b']));
    assert.deepEqual((await call('',{query:{status:'exhausted'}})).items.map(row=>row.id),[last.id]);
    const historical=await create({amount:10});
    await db.query("UPDATE product_cdk SET created_by=NULL,expires_at=now()-interval '1 hour' WHERE id=$1",[historical.id]);
    const [expired]=(await call('',{query:{status:'expired'}})).items;
    assert.equal(expired.id,historical.id);
    assert.equal(expired.created_by,null);
    assert.equal(expired.batch_id,null);
    assert.equal((await db.query('SELECT count(*)::int AS total FROM cdk_test_credits')).rows[0].total,3);
});
