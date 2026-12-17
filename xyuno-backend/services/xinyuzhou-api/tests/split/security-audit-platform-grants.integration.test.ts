import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createManagementApp} from '../../../service-admin-server/src/api/app.js';
import {BootstrapService} from '../../../service-admin-server/src/business/bootstrap.js';
import {PgBootstrapRepository} from '../../../service-admin-server/src/data/bootstrap-repository.js';
import {LegacyResponseCleaner,RootAndDigestCredentials} from '../../../service-admin-server/src/infrastructure/credentials.js';
import type {BootstrapConfiguration} from '../../../service-admin-server/src/ports/bootstrap.js';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {createBusinessAdmin} from '../../src/runtime/business-admin.js';
import {createHttpApp} from '../../src/api/http-app.js';
import {BusinessError} from '../../src/api/errors.js';

test('formal bootstrap signs independent tenant audit permissions and Business logs authorized reads and exports',async t=>{
    const platform=await localCaseDatabase(), business=await localCaseDatabase();
    const platformDb=new Database(platform.config);
    let runtime:ReturnType<typeof createBusinessAdmin>|undefined, platformHttp:ReturnType<typeof createServer>|undefined,
        businessHttp:ReturnType<typeof createServer>|undefined;
    t.after(async()=>{
        for(const server of [businessHttp,platformHttp]) if(server?.listening)
            await new Promise<void>(resolve=>server.close(()=>resolve()));
        await runtime?.close();await platformDb.close();await platform.close();await business.close();
    });
    const archive=new Database(business.config);
    try {await migrateCaseSchema(archive);}
    finally {await archive.close();}
    await platformDb.query(`
        CREATE SCHEMA platform;
        CREATE TABLE platform.accounts(id text primary key,name text,role text,disabled bigint);
        CREATE TABLE platform.access_keys(id text primary key,account_id text,digest text,revoked bigint,expires_at bigint);
        CREATE TABLE platform.app_owners(sn text,code text,creator_id text,user_id text,config text);
    `);
    const tokens=new Map<string,string>();
    for(const [index,id] of ['content','export','specialist','wrong-tenant','ordinary'].entries()){
        const token='mk-'+String(index).repeat(40);
        tokens.set(id,token);
        await platformDb.query("INSERT INTO platform.accounts VALUES($1,$1,'dealer',0)",[id]);
        await platformDb.query("INSERT INTO platform.access_keys VALUES($1,$1,$2,0,10)",
            [id,createHash('sha256').update(token).digest('hex')]);
    }
    const base={settings:{},voices:[],clientUrl:'',promptVariable:'',configuredSnCount:0};
    const makePlatform=(grants:Partial<BootstrapConfiguration>)=>createManagementApp(
        new BootstrapService(new PgBootstrapRepository(platformDb.pool),new RootAndDigestCredentials('test-root'),
            {...base,...grants},()=>1),new LegacyResponseCleaner([]));
    let platformApp=makePlatform({
        securityAuditContentOperators:[{accountId:'content',tenantId:'content'},{accountId:'wrong-tenant',tenantId:'content'}],
        securityAuditExportOperators:[{accountId:'export',tenantId:'export'}],
        securityRiskReviewOperators:[{accountId:'specialist',tenantId:'specialist'}],
    });
    platformHttp=createServer((req,res)=>platformApp(req,res)).listen(0,'127.0.0.1');
    await once(platformHttp,'listening');
    const platformAddress=platformHttp.address();
    assert.ok(platformAddress&&typeof platformAddress==='object');
    runtime=createBusinessAdmin(business.config,'http://127.0.0.1:'+platformAddress.port,undefined,undefined);
    await runtime.ready;
    for(const id of tokens.keys()) await runtime.db.query(`INSERT INTO business_archive.security_audit_records
        (id,detection_request_id,service_code,request_time,raw,tenant_id,content)
        VALUES($1,$1,'query_security_check_pro',now(),'{}',$1,'private text')`,[id]);
    businessHttp=createServer(createHttpApp(runtime,error=>error instanceof BusinessError
        ? {status:error.status,code:error.code,message:error.message}:undefined,'business-admin')).listen(0,'127.0.0.1');
    await once(businessHttp,'listening');
    const address=businessHttp.address();
    assert.ok(address&&typeof address==='object');
    const request=async (actor:string,path:string,status=200)=>{
        const response=await fetch('http://127.0.0.1:'+address.port+'/admin/v1/product/security-audit'+path,
            {headers:{authorization:'Bearer '+tokens.get(actor)}});
        const payload=await response.json();
        assert.equal(response.status,status);
        return payload.data;
    };
    assert.deepEqual(await request('content','/records/content/content'),{id:'content',content:'private text'});
    await request('content','/records/export',403);
    await request('content','/records/export/content',404);
    const csv=await request('export','/records/export');
    assert.ok(csv&&typeof csv==='object'&&'record_count' in csv&&csv.record_count===1);
    for(const id of ['export','specialist','wrong-tenant','ordinary'])
        await request(id,'/records/'+id+'/content',403);
    for(const id of ['specialist','wrong-tenant','ordinary'])
        await request(id,'/records/export',403);
    assert.deepEqual((await runtime.db.query(`SELECT actor_id,tenant_id,access_kind,target,row_count
        FROM business_archive.moderation_audit_access ORDER BY accessed_at`)).rows,[
        {actor_id:'content',tenant_id:'content',access_kind:'record_content',target:'content',row_count:1},
        {actor_id:'export',tenant_id:'export',access_kind:'export_records',target:null,row_count:1},
    ]);
    platformApp=makePlatform({});
    await request('content','/records/content/content',403);
    await request('export','/records/export',403);
    assert.equal((await runtime.db.query('SELECT count(*)::int AS total FROM business_archive.moderation_audit_access')).rows[0].total,2);
});
