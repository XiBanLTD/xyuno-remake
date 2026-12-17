import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { BusinessError as HttpError } from "../../src/api/errors.js";
import { createHttpApp } from "../../src/api/http-app.js";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { fullDataNetworkGuard } from "../helpers/full-data-seed.mjs";
import { temporaryPostgres } from "../helpers/postgres.mjs";

async function listen(server: Server) {
    await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    assert.ok(address && typeof address==="object");
    return {
        origin:"http://127.0.0.1:"+address.port,
        close:()=>new Promise<void>((resolve,reject)=>{
            server.close(error=>error?reject(error):resolve());
            server.closeAllConnections();
        }),
    };
}

test("local rollout timeout and rollback preserve in-flight decisions and tenant scope",{timeout:15000},async t=>{
    for(const key of ["SECURITY_AUDIT_LOCAL_DATABASE_URL",...Object.keys(process.env).filter(key=>key.startsWith("ALIBABA_CLOUD_"))])
        assert.ok(!process.env[key],key+" must be absent from the local rollout");
    const postgres=temporaryPostgres();
    const db=new Database(postgres.config,"public");
    const network=fullDataNetworkGuard();
    const cleanups: (()=>Promise<void>)[]=[];
    t.after(async()=>{
        try {
            for(const close of cleanups.reverse()) await close();
        } finally {
            try { await db.close(); }
            finally {
                postgres.close();
                network.release();
            }
        }
        assert.equal(network.blocked,0);
    });
    await migrateCaseSchema(db);

    const token=randomUUID(), operator=randomUUID(), detectorToken=randomUUID();
    const detectorCalls:string[]=[];
    const pending=Promise.withResolvers<()=>void>();
    const slow=Promise.withResolvers<()=>void>();
    const detector=await listen(createServer(async(req,res)=>{
        assert.equal(req.headers.authorization,"Bearer "+detectorToken);
        const chunks=[];
        for await(const chunk of req) chunks.push(chunk);
        const {data_id,service}=JSON.parse(Buffer.concat(chunks).toString());
        assert.ok(["query_security_check_pro","response_security_check_pro"].includes(service));
        detectorCalls.push(data_id);
        const reply=()=>res.end(JSON.stringify({
            Code:200,RequestId:"detected-"+data_id,Data:{Suggestion:"watch",RiskLevel:"R2",Labels:[]},
        }));
        if(data_id==="expired") slow.resolve(reply);
        else if(data_id==="in-flight") pending.resolve(reply);
        else if(data_id==="upstream-error") {res.writeHead(502);res.end();}
        else reply();
    }));
    cleanups.push(detector.close);
    const management=await listen(createServer((req,res)=>{
        const authenticated=req.headers.authorization==="Bearer "+operator;
        res.writeHead(authenticated?200:401,{"Content-Type":"application/json"});
        res.end(JSON.stringify(authenticated?{principal:{id:"rollout-operator",role:"superadmin"}}:{}));
    }));
    cleanups.push(management.close);
    const environment={
        GUARDRAIL_ACTIVE_PROVIDER:"gateway",
        GUARDRAIL_GATEWAY_URL:detector.origin,
        GUARDRAIL_GATEWAY_TOKEN:detectorToken,
        GUARDRAIL_POLICIES_JSON:JSON.stringify([{ref:"rollout",version:"baseline",mode:"enforce"}]),
    };
    const previous=Object.fromEntries(Object.keys(environment).map(key=>[key,process.env[key]]));
    Object.assign(process.env,environment);
    let business;
    try {
        business=createBusinessAdmin(postgres.config,management.origin,undefined,undefined,token);
    } finally {
        for(const [key,value] of Object.entries(previous)) {
            if(value===undefined) delete process.env[key]; else process.env[key]=value;
        }
    }
    cleanups.push(business.close);
    const admin=await listen(createServer(createHttpApp(business,error=>error instanceof HttpError?error:undefined,"business-admin")));
    cleanups.push(admin.close);
    const ingress=await listen(business.caseListener(token));
    cleanups.push(ingress.close);
    const policyPath=admin.origin+"/admin/v1/product/security-audit/guardrail-policies";
    const scope={tenant_id:"tenant-a",policy_ref:"rollout",channel:"conversation",scene:"private_chat",direction:"input"};
    const mutate=async (body:object,rollback=false)=>{
        const response=await fetch(policyPath+(rollback?"/rollback":""),{
            method:rollback?"POST":"PATCH",
            headers:{Authorization:"Bearer "+operator,"Content-Type":"application/json"},
            body:JSON.stringify({...scope,...body}),
        });
        assert.equal(response.status,200);
        return (await response.json()).data;
    };
    const check=async (id:string,override:Record<string,unknown>={})=>{
        const response=await fetch(ingress.origin+"/internal/v1/inference-moderation",{
            method:"POST",
            headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
            body:JSON.stringify({
                ...scope,request_id:id,operation_id:id,account_id:"local-test-account",model_id:"fixture",model_version:"1",
                text:"synthetic rollout fixture",input_attribution:"current_user",...override,
            }),
        });
        assert.equal(response.status,200);
        return (await response.json()).data;
    };

    const defaults={timeout_ms:1500,requests_per_minute:100};
    await mutate({...defaults,revision:0,mode:"enforce",reason:"baseline settings"});
    const start=await check("before");
    assert.equal(start.allowed,false);
    const outside=await check("outside",{tenant_id:"tenant-b"});
    assert.equal(outside.allowed,false);
    assert.equal(outside.policy_version,"baseline");

    await mutate({...defaults,revision:1,mode:"observe",reason:"roll out to tenant-a conversation input"});
    const canary=await check("canary");
    assert.equal(canary.allowed,true);
    assert.notEqual(canary.policy_version,start.policy_version);
    for(const [id,override] of [
        ["outside-canary",{tenant_id:"tenant-b"}],
        ["direct-canary",{channel:"direct"}],
        ["output-canary",{direction:"output",input_attribution:"model_output"}],
    ] as const) assert.equal((await check(id,override)).allowed,false);
    assert.equal((await check("upstream-error")).allowed,false);

    const expiredCheck=check("expired");
    const lateExpired=await slow.promise;
    assert.equal((await expiredCheck).allowed,false);
    const finishPending=check("in-flight");
    const latePending=await pending.promise;
    const rollback=await mutate({revision:2,target_revision:1,reason:"rollback after unsuccessful canary calls"},true);
    assert.deepEqual([rollback.revision,rollback.rollback_revision,rollback.mode],[3,1,"enforce"]);
    const newResult=await check("after");
    assert.equal(newResult.allowed,false);
    assert.notEqual(newResult.policy_version,canary.policy_version);
    const pinned=await check("in-flight",{
        direction:"output",input_attribution:"model_output",expected_policy_version:canary.policy_version,
    });
    assert.equal(pinned.allowed,false);
    assert.equal(pinned.policy_version,newResult.policy_version);
    latePending();
    const prior=await finishPending;
    assert.equal(prior.allowed,true);
    assert.equal(prior.policy_version,canary.policy_version);
    lateExpired();
    assert.equal((await check("in-flight")).allowed,false);
    assert.equal((await check("expired")).allowed,false);
    const afterReplay=await check("after");
    assert.deepEqual([afterReplay.allowed,afterReplay.status,afterReplay.operation_id,afterReplay.policy_version],
        [false,"completed","after",newResult.policy_version]);
    assert.equal(detectorCalls.filter(id=>id==="in-flight").length,1);
    assert.equal(detectorCalls.filter(id=>id==="expired").length,1);
    assert.equal(detectorCalls.filter(id=>id==="after").length,1);

    const {rows}=await db.query(`SELECT data_id, tenant_id, raw->>'policy_version' AS version,
        raw->>'failure_reason' AS failure, raw->>'status' AS status, raw->>'mode' AS mode,
        (raw->>'allowed')::boolean AS allowed, content
        FROM business_archive.security_audit_records WHERE raw->>'source'='realtime_guardrail'`);
    const record=(id:string)=>{
        const matches=rows.filter(row=>row.data_id===id);
        assert.equal(matches.length,1,id);
        assert.equal(matches[0].content,null);
        return matches[0];
    };
    for(const [id,failure] of [["expired","moderation_timeout"],["upstream-error","moderation_upstream_failed"]]) {
        const row=record(id);
        assert.deepEqual([row.version,row.failure,row.status,row.allowed],[canary.policy_version,failure,"unconfirmed",false]);
    }
    for(const [id,version,mode,allowed] of [
        ["in-flight",canary.policy_version,"observe",true],
        ["after",newResult.policy_version,"enforce",false],
        ["outside-canary","baseline","enforce",false],
    ]) {
        const row=record(id);
        assert.deepEqual([row.version,row.mode,row.allowed],[version,mode,allowed]);
    }
    assert.equal(record("outside-canary").tenant_id,"tenant-b");
    const history=await fetch(policyPath+"?"+new URLSearchParams(scope),{headers:{Authorization:"Bearer "+operator}});
    assert.equal(history.status,200);
    assert.deepEqual((await history.json()).data.items.map(row=>[row.revision,row.mode,row.rollback_revision,row.actor_id]),[
        [3,"enforce",1,"rollout-operator"],[2,"observe",null,"rollout-operator"],[1,"enforce",null,"rollout-operator"],
    ]);
});
