import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { Database } from '../../src/data/database.js';
import { migrateCaseSchema, assertCaseSchema } from '../../src/data/cases/migrations.js';
import { PgRiskReviewStore } from '../../src/data/security-audit/risk-reviews.js';
test('formal Business migrations and risk decisions work in an isolated database', async () => {
    const admin = new pg.Client({ host: '127.0.0.1', database: 'postgres' });
    await admin.connect();
    const name = 'risk_review_' + randomUUID().replaceAll('-', '');
    await admin.query('CREATE DATABASE ' + name + ' TEMPLATE template0');
    const db = new Database({ host: '127.0.0.1', database: name });
    try {
        await migrateCaseSchema(db);
        await assertCaseSchema(db);
        await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,account_id,tenant_id) VALUES('audit','request','query_security_check_pro',now(),'{"model_id":"model-test","policy_ref":"policy-test"}','a','t')`);
        const store = new PgRiskReviewStore(db), input = { audit_record_id: 'audit', tenant_id: 't', account_id: 'a', direction: 'output' as const };
        const [a, b] = await Promise.all([store.open(input), store.open(input)]);
        assert.equal(a.id, b.id);
        assert.equal((await store.get(a.id, 't'))?.evidence?.model_id, 'model-test');
        assert.equal((await store.list('t', 'a', 1, 'audit')).length, 1);
        assert.equal((await store.list('t', 'a', 1, 'absent')).length, 0);
        assert.equal((await store.summary('t', 'a', 'absent')).pending, 0);
        assert.equal((await store.summary('t', 'a', 'audit')).pending, 1);
        assert.equal((await store.list('other', 'a', 1, 'audit')).length, 0);
        assert.equal((await store.summary('other', 'a', 'audit')).pending, 0);
        assert.equal(await store.get(a.id, 'other'), undefined);
        const result = await store.decide(a.id, 't', 0, 'confirmed', '人工复核', 'r');
        assert.equal(result?.revision, 1);
        assert.equal(await store.decide(a.id, 't', 0, 'dismissed', '重复', 'r'), undefined);
        for (const [id, account, raw, link, visible, counted] of [
            ['raw-conflict', 'a', {input_attribution:'current_user',direction:'output'}, {}, false, 0],
            ['link-conflict', 'a', {input_attribution:'current_user',direction:'input'}, {direction:'output'}, false, 0],
            ['indirect-user', null, {input_attribution:'current_user',related_account_id:'a'}, {}, false, 0],
            ['foreign-account', 'other', {input_attribution:'current_user',related_account_id:'a'}, {}, false, 0],
            ['foreign-tenant', 'a', {input_attribution:'current_user'}, {}, false, 0],
            ['legacy', 'a', {input_attribution:'current_user',allowed:'false'}, {}, true, 1],
            ['context', null, {input_attribution:'mixed_context',related_account_id:'a',allowed:false}, {}, true, 0],
        ] as const) {
            await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,account_id,tenant_id,link_evidence) VALUES($1,$1,'query_security_check_pro',now(),$2,$3,$4,$5)`, [id,raw,account,id==='foreign-tenant'?'other':'t',link]);
            const review = await store.open({audit_record_id:id,tenant_id:'t',account_id:'a',direction:'input'});
            await store.decide(review.id,'t',0,'confirmed','证据核对','r');
            const detail = await store.get(review.id,'t');
            assert.equal(detail?.evidence !== null,visible,id);
            assert.equal((await store.list('t','a',1,id))[0].evidence !== null,visible,id);
            assert.equal((await store.summary('t','a',id)).confirmed_user_violations,counted,id);
            if (visible) assert.equal(detail?.evidence?.allowed,id==='context'?false:null,id);
        }
        const summary = await store.summary('t', 'a');
        assert.equal(summary.confirmed_user_violations, 1);
        assert.equal(summary.model_output_confirmed, 1);
    }
    finally {
        await db.pool.end();
        await admin.query('DROP DATABASE ' + name);
        await admin.end();
    }
});
