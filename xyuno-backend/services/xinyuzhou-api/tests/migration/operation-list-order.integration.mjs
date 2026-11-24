import assert from 'node:assert/strict';
import {test} from 'node:test';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
import {PgInvitationsUnit} from '../../src/data/repositories/invitations.js';
import {InvitationsService} from '../../src/business/auth/invitations.js';
import {PgCaseStore} from '../../src/data/cases/repository.js';
import {PgWorkflowStore} from '../../src/data/cases/workflows.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {CaseService} from '../../src/business/cases/service.js';
import {WorkflowService} from '../../src/business/cases/workflows.js';
import {operationSortFields} from '@xinyuzhou/contracts/operation-sort';

test('operational table order is global, scoped, and bound to its cursor', async t=>{
    const {db,call}=await endpointFixture(t,'operations-order',{
        createTestDatabase: process.env.XYUNO_PILOT_LOCAL_PG==='1' ? localPilotDatabase : undefined,
    });
    const request=(resource,sort,cursor='',status=200)=>call('GET','/admin/v1/product/'+resource+'?'+new URLSearchParams({sort,cursor,limit:'1'}),undefined,{actor:'dealer',status});
    await db.query(`INSERT INTO product_activities(id,tenant_id,title,primary_reward,ends_at) VALUES
        ('a','tenant-a','Z',20,NULL),('b','tenant-a','A',2,'2026-11-23T10:00:00.000001Z'),
        ('c','tenant-a','C',2,'2026-11-23T10:00:00.000003Z'),('d','tenant-b','D',100,NULL)`);
    // Exercise every advertised expression against the actual PostgreSQL schema.
    for(const [resource,fields] of Object.entries(operationSortFields)) {
        if(['registration-invites','work-orders'].includes(resource)) continue;
        const path=resource==='invite-policy'?'invite-policy/records':resource;
        for(const field of Object.keys(fields)) {
            const page=await request(path,field+':asc');
            assert.ok(Array.isArray(page.items));
        }
    }
    for(const [sort,expected] of [['primary_reward:desc',['a','c','b']],['name:asc',['b','c','a']],
        ['ends_at:asc',['b','c','a']],['ends_at:desc',['c','b','a']]]) {
        let cursor='';
        for(const id of expected) {
            const page=await request('activities',sort,cursor);
            assert.deepEqual(page.items.map(row=>row.id),[id],sort);
            assert.ok(!('sort_value' in page.items[0]));
            cursor=page.next_cursor;
        }
        assert.equal(cursor,null);
    }
    const actor={id:'root',role:'superadmin'};
    await db.query(`INSERT INTO registration_invites(code,app_id,created_by,created_at)
        VALUES ('aaaabbbbccccdddd','test-order','root','2026-11-23T01:00:00.000002Z'),
            ('eeeeffffgggghhhh','test-order','root','2026-11-23T01:00:00.000001Z')`);
    const invites=new InvitationsService(new PgInvitationsUnit(db),'test-order');
    const firstInvite=await invites.list(actor,'',null,'','',1,'created_at:asc');
    const secondInvite=await invites.list(actor,firstInvite.next_cursor,null,'','',1,'created_at:asc');
    assert.equal(firstInvite.items[0].code,'eeeeffffgggghhhh');
    assert.equal(secondInvite.items[0].code,'aaaabbbbccccdddd');

    await migrateCaseSchema(db);
    const enrich=async (_actor,_domain,ids)=>ids.map(id=>({id,account_name:id}));
    const cases=new CaseService(new PgCaseStore(db),enrich);
    const orders=new WorkflowService(new PgWorkflowStore(db),enrich);
    for(const [id,amount] of [['A',2],['B',10],['C',2]]) {
        const at='2026-11-23T10:10:00Z';
        await cases.receive({event_id:'w:'+id,domain:'withdrawal',case_id:id,attempt_id:id,tenant_id:'tenant-a',
            account_id:'ac-'+id,status:'pending',version:'1',submitted_at:at,recorded_at:at,evidence:{id,amount,account_id:'ac-'+id},outcome:{}});
        await db.query(`INSERT INTO business_archive.work_orders(id,domain,case_id,attempt_id,tenant_id,source,state,conclusion)
            VALUES ($1,'withdrawal',$1,$1,'tenant-a','report','completed',$2)`,[id,id==='B'?null:'x']);
    }
    let caseCursor='',workflowCursor='';
    for(const id of ['A','C','B']) {
        const page=await cases.read('withdrawal',undefined,{actor,query:{sort:'amount:asc',limit:'1',cursor:caseCursor}});
        assert.equal(page.items[0].id,id);
        caseCursor=page.next_cursor;
        const workflow=await orders.orders({actor,query:{sort:'conclusion:asc',limit:'1',cursor:workflowCursor}});
        assert.equal(workflow.items.find(row=>['A','C','B'].includes(row.id))?.id,id);
        workflowCursor=workflow.next_cursor;
    }
    const undecided=await orders.orders({actor,query:{states:'completed,failed',conclusions:'undecided,approved',limit:'10'}});
    assert.deepEqual(undecided.items.map(row=>row.id),['B']);
    const invitesFiltered=await invites.list(actor,'',null,'','active,used',10);
    assert.equal(invitesFiltered.total,2);
    await db.query("UPDATE product_activities SET enabled=false WHERE id='b'");
    const disabled=await call('GET','/admin/v1/product/activities?filter_enabled=false',undefined,{actor:'dealer'});
    assert.deepEqual(disabled.items.map(row=>row.id),['b']);
    const {next_cursor}=await request('activities','ends_at:asc');
    await request('activities','starts_at:asc',next_cursor,400);
    await request('activities','',next_cursor,400);
    await request('activities','arbitrary:asc','',400);
});
