import assert from "node:assert/strict";
import test from "node:test";
import { performance } from "node:perf_hooks";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgAuditStore } from "../../src/data/security-audit/repository.js";
import { PgAuditMetrics } from "../../src/data/security-audit/metrics.js";
import { ModerationService } from "../../src/business/moderation/service.js";
import { PgModerationStore } from "../../src/data/security-audit/moderation.js";
import { AuditMetrics } from "../../src/business/security-audit/metrics.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";

const root = {id:"root",role:"superadmin"};
const ordinary = {id:"ordinary",role:"dealer",tenant_id:"tenant-a"};
const stamp = "2026-02-02T07:00:10.000Z";
const window = {from:"2026-02-02T06:00:00.000Z",to:"2026-02-02T09:00:00.000Z"};

test("business objects, partial coverage, same turn attribution, tenant filtering and sample protection", async () => {
    const fixture=await localCaseDatabase();
    const db=new Database(fixture.config);
    try {
        await migrateCaseSchema(db);
        const metrics=new AuditMetrics(new PgAuditMetrics(db));
        const insert=async (id:string, source:string, level:string|null, tenant:string, extra: Record<string,unknown>) => {
            const {tags = [], ...details}=extra;
            await db.query(`INSERT INTO business_archive.security_audit_records
                (id,detection_request_id,service_code,request_time,risk_level,labels,raw,tenant_id,account_id,link_evidence)
                VALUES($1,$1,'fixture',$2,$3,$4,$5,$6,'account',$7)
                ON CONFLICT (id) DO NOTHING`,
                [id, stamp, level, JSON.stringify(tags), {source,mode:"enforce",status:level?"detected":"unconfirmed",
                    ...(level&&{routing_level:level}),...details}, tenant,
                    source==="frozen_work_moderation"?{case_id:"case",attempt_id:"version-1",direction:"card"}:{}]);
        };
        for(const [id,item,level,tags] of [["t","title","R1",["sexual"]],["b","body","R3",["sexual","violence"]],["i","image",null,[]]] as const)
            await insert(id,"frozen_work_moderation",level,"tenant-a",{item,tags,scene:"public_work"});
        await insert("t","frozen_work_moderation","R1","tenant-a",{item:"title",tags:["sexual"]});
        const turn={request_id:"turn-1",model_id:"visible-model",model_version:"1",channel:"direct",detector_called:true};
        await insert("input","realtime_guardrail","R0","tenant-a",{...turn,direction:"input",input_attribution:"current_user"});
        await insert("context","realtime_guardrail","R1","tenant-a",{...turn,direction:"input",input_attribution:"mixed_context"});
        await insert("output","realtime_guardrail","R4","tenant-a",{...turn,tags:["暴恐"],direction:"output",input_attribution:"model_output"});
        await insert("foreign","realtime_guardrail","R4","tenant-b",{...turn,direction:"output",input_attribution:"model_output"});
        const result=await metrics.summary(ordinary,window) as any;
        assert.equal(result.overview.eligible,3);
        assert.equal(result.overview.covered,2);
        assert.equal(result.overview.partial,1);
        assert.equal(result.overview.risk,3);
        assert.equal(result.overview.confirmed_leak,null);
        assert.equal(result.overview.unique_users,1);
        assert.equal(result.attribution.paired_turns,1);
        assert.equal(result.attribution.low_input_high_output,1);
        assert.equal(result.attribution.user_input_risk,0);
        assert.equal(result.matrix.find((row:any)=>row.category==="sexual"&&row.level==="R3").total,1);
        assert.equal(result.matrix.find((row:any)=>row.category==="violence"&&row.level==="R3").total,1);
        assert.equal(result.matrix.find((row:any)=>row.category==="violence_or_terrorism"&&row.level==="R4").total,1);
        assert.equal(result.matrix.find((row:any)=>row.category==="terrorism"&&row.level==="R4").total,0);
        const combined=await metrics.records(ordinary,{...window,risk_category:"violence_or_terrorism",risk_level:"R4"},"risk",1,25,false);
        assert.equal("total" in combined && combined.total,0);
        assert.equal(result.technical.records,6);
        const list=await metrics.records(ordinary,window,"risk",1,25,false);
        assert.equal("total" in list && list.total,2);
        if ("items" in list) assert.ok(list.items.every(item=>item.risk_level!=="R4"));
        const csv=await metrics.records(ordinary,window,"risk",1,25,true);
        assert.equal("record_count" in csv && csv.record_count,2);
        const restricted=await metrics.records(root,{...window,tenant_id:"tenant-a",risk_level:"R4"},"risk",1,25,false);
        assert.equal("total" in restricted && restricted.total,1);
        await assert.rejects(metrics.summary(ordinary,{...window,tenant_id:"tenant-b"}));
        assert.equal((await metrics.summary(ordinary,{...window,model_id:"visible-model"})).protected,true);
        assert.equal(result.segments.models.length,0);
        assert.equal((await metrics.summary(ordinary,{...window,channel:"direct"})).protected,true);
        const small=await metrics.records(ordinary,{...window,channel:"direct"},"risk",1,25,false);
        assert.equal("total" in small && small.total,null);

        // A late result changes its original occurrence hour; a reconciled history alias is subtracted.
        await insert("late","provider_history",null,"tenant-a",{});
        const before=(await metrics.summary(ordinary,window) as any).technical;
        await db.query("UPDATE business_archive.security_audit_records SET reconciled_to='input' WHERE id='late'");
        const after=(await metrics.summary(ordinary,window) as any).technical;
        assert.equal(before.records,after.records+1);
        assert.equal(after.trend.length,1);
        assert.equal(new Date(after.trend[0].hour).toISOString(),"2026-02-02T07:00:00.000Z");
    } finally {
        await db.close();
        await fixture.close();
    }
});

test("actual block receipts and scoped public spotchecks have distinct evidence and counters", async () => {
    const fixture=await localCaseDatabase();
    const db=new Database(fixture.config);
    try {
        await migrateCaseSchema(db);
        const service=new ModerationService([{ref:"fixture",mode:"enforce"}],{
            check:async()=>({suggestion:"block",request_id:"supplier",labels:["violence"],risk_level:"R3"}),
        },new PgModerationStore(db));
        const input={tenant_id:"tenant-a",account_id:"account",operation_id:"output",request_id:"same-turn",
            model_id:"fixture-model",model_version:"1",policy_ref:"fixture",direction:"output",text:"synthetic fixture"} as const;
        const result=await service.check(input);
        assert.equal(result.allowed,false);
        assert.equal(result.blocked_by_risk,true);
        const time=new Date();
        const period={from:new Date(+time-3600000).toISOString(),to:new Date(+time+60000).toISOString()};
        const metrics=new AuditMetrics(new PgAuditMetrics(db));
        const forecast=await metrics.summary(root,period) as any;
        assert.equal(forecast.overview.blocked,null,"AI policy denial alone is not a gate receipt");
        const {text:_text,...identity}=input;
        const receipt={...identity,occurred_at:time.toISOString(),failure_reason:"moderation_blocked"} as const;
        await service.recordBlock({...receipt,tenant_id:"tenant-b"});
        assert.equal((await metrics.summary(root,period) as any).overview.blocked,null);
        await Promise.all([service.recordBlock(receipt),service.recordBlock(receipt)]);
        assert.equal((await metrics.summary(root,period) as any).overview.blocked,1);

        await db.query(`INSERT INTO business_archive.security_audit_records
          (id,detection_request_id,service_code,request_time,risk_level,labels,raw,tenant_id,account_id,link_evidence)
          VALUES ('work','work','fixture',now(),'R0','[]',$1,'tenant-a','author',$2)`,
          [{source:"frozen_work_moderation",status:"detected",routing_level:"R0",scene:"public_work",item:"title"},
           {case_id:"work",attempt_id:"v1",direction:"card"}]);
        const outcome=async (tenant:string,kind:string,id:string)=>db.query(`
          INSERT INTO business_archive.moderation_outcome_evidence
            (tenant_id,case_id,attempt_id,kind,occurred_at,evidence_id) VALUES($1,'work','v1',$2,now(),$3)`,[tenant,kind,id]);
        await outcome("tenant-a","spotcheck","confirmed");
        await outcome("tenant-a","confirmed_violation","spotcheck");
        await outcome("tenant-b","exposure","another-tenant");
        const before=await metrics.summary(root,period) as any;
        assert.equal(before.overview.spotcheck_sample,1);
        assert.equal(before.overview.estimated_miss,1);
        assert.equal(before.overview.confirmed_leak,null);
        await outcome("tenant-a","exposure","client-receipt");
        assert.equal((await metrics.summary(root,period) as any).overview.confirmed_leak,1);
        const drill=await metrics.records(root,period,"leak",1,25,false);
        assert.equal("total" in drill && drill.total,1);
    } finally {
        await db.close();
        await fixture.close();
    }
});

test("legacy dashboard reuses the immutable dimension projection until provider evidence changes", async () => {
    const fixture=await localCaseDatabase();
    const db=new Database(fixture.config);
    try {
        await migrateCaseSchema(db);
        const row={id:"historical",scan:JSON.stringify({Detail:[{Type:"promptAttack",Level:"S2",Result:[{Label:"fixture",Level:"S2"}]}]})};
        await db.query(`INSERT INTO business_archive.security_audit_records
          (id,detection_request_id,service_code,request_time,content,scan_result,raw,tenant_id,account_id)
          VALUES($1,$1,'query_security_check',$2,'private-fixture',$3,'{}','tenant-a','user')`,[row.id,stamp,row.scan]);
        const scope={superadmin:false,tenant_id:"tenant-a"};
        const period={days:1,time_zone:"Asia/Shanghai",start_at:window.from,end_at:window.to,grain:"day",counting_unit:"scan_record"} as const;
        const audit=new PgAuditStore(db);
        const read=(dimension:"all"|"promptAttack"="promptAttack")=>audit.dashboard(scope,period,dimension,"all");
        const projected=async()=> (await db.query(`SELECT revision::int revision,evidence,xmin::text created_in
            FROM business_archive.security_audit_dashboard_projection WHERE record_id=$1`,[row.id])).rows[0];
        const cold=await read();
        assert.equal(cold.total,1);
        assert.equal(cold.risk_count,1);
        const cached=await projected();
        assert.deepEqual(cached.evidence.dimensions,[["promptAttack",true]]);
        assert.ok(!JSON.stringify(cached.evidence).includes("private-fixture"));
        assert.deepEqual(await read(),cold);
        assert.deepEqual(await projected(),cached);
        await db.query("UPDATE business_archive.security_audit_records SET scan_result=$2 WHERE id=$1",
            [row.id,JSON.stringify({Detail:[{Type:"promptAttack",Level:"S0",Result:[]}]})]);
        const updated=await read();
        assert.equal(updated.total,1);
        assert.equal(updated.risk_count,0);
        assert.equal((await projected()).revision,2);
        assert.deepEqual((await projected()).evidence.dimensions,[["promptAttack",false]]);
    } finally {
        await db.close();
        await fixture.close();
    }
});

test("normalized audit and hourly summaries reconcile on a late production-shaped fixture", {timeout: 600_000}, async () => {
    const fixture=await localCaseDatabase();
    const db=new Database(fixture.config);
    try {
        await migrateCaseSchema(db);
        await db.query(`INSERT INTO business_archive.security_audit_records
            (id,detection_request_id,service_code,request_time,risk_level,labels,raw,tenant_id,account_id)
            SELECT 'batch-'||n,'batch-'||n,'query_security_check',
              '2026-02-02T07:00:00Z'::timestamptz+((n%60)||' minutes')::interval,
              CASE WHEN n%20=0 THEN 'R2' ELSE 'R0' END,'[]',
              jsonb_build_object('source','realtime_guardrail','mode','enforce','status','detected',
                'direction','input','input_attribution','current_user','detector_called',true,'request_id','req-'||n,
                'model_id','fixture','model_version','1','channel','direct','role_card_version','fixture-role',
                'moderation_correlation','batch-gate-'||n,'detection_duration_ms',n%150),
              'tenant-a','account-'||(n%1000)
            FROM generate_series(1,10000) n`);
        await db.query(`INSERT INTO business_archive.moderation_gate_observations VALUES
            ('batch-gate-20','2026-02-02T07:21:00Z')`);
        const store=new PgAuditMetrics(db);
        if (process.env.XYUNO_METRICS_EXPLAIN === "1") {
            const original=db.transaction.bind(db);
            let explain=true;
            db.transaction=(fn,opts)=>original(async client=>{
                const query=client.query.bind(client);
                const wrapped=((sql: string, values?: unknown[])=>{
                    if(!explain || !sql.includes("matrix AS")) return query(sql,values);
                    explain=false;
                    return query("EXPLAIN (ANALYZE, BUFFERS, SETTINGS) " + sql,values).then(result=>{
                        console.log(result.rows.map(row=>row["QUERY PLAN"]).join("\n"));
                        return query(sql,values);
                    });
                }) as typeof client.query;
                return fn(new Proxy(client,{get:(target,key)=>key==="query"?wrapped:Reflect.get(target,key)}));
            },opts);
        }
        const scope={superadmin:false,tenant_id:"tenant-a"};
        const scoped={...window,model_id:"fixture",tenant_id:"tenant-a"};
        const benchmarks: Array<{id:string;status:string;evidence:Record<string,number>}>=[];
        for(const phase of ["cold","analyzed"] as const){
            if(phase==="analyzed") await db.query("ANALYZE business_archive.moderation_metric_facts; ANALYZE business_archive.moderation_metric_hourly");
            const elapsed:number[]=[];
            await Promise.all(Array.from({length:4},async () => {
                for(let run=0;run<5;run++){
                    const start=performance.now();
                    const result=await store.summary(scope,scoped) as any;
                    elapsed.push(performance.now()-start);
                    assert.equal(result.overview.eligible,10000);
                    assert.equal(result.overview.risk,500);
                    assert.equal(result.overview.unique_users,1000);
                    assert.equal(result.technical.detector_calls,10000);
                    assert.equal(result.segments.models[0].per_10000,500);
                    for(const segment of ["models","role_cards","channels"]) assert.equal(result.segments[segment][0].blocked,1);
                }
            }));
            elapsed.sort((a,b)=>a-b);
            const p95=elapsed[Math.ceil(elapsed.length*.95)-1];
            benchmarks.push({id:"audit_metrics_p95_"+phase,status:p95<2000?"pass":"fail",
                evidence:{rows:10000,requests:elapsed.length,concurrency:4,p95_ms:Math.round(p95),duration_threshold_ms:2000}});
        }
        const legacy=new PgAuditStore(db);
        const legacyPeriod={days:1,time_zone:"Asia/Shanghai",start_at:window.from,end_at:window.to,grain:"day",counting_unit:"scan_record"} as const;
        const legacyQuery=()=>legacy.dashboard(scope,legacyPeriod,"all","all",{model_id:"fixture"});
        const baseline=await legacyQuery();
        assert.equal(baseline.total,10000);
        const projections=await db.query<{count:number}>("SELECT count(*)::int count FROM business_archive.security_audit_dashboard_projection");
        assert.equal(projections.rows[0].count,10000);
        const measurements:number[]=[];
        await Promise.all(Array.from({length:4},async ()=>{
            for(let run=0;run<5;run++){
                const started=performance.now();
                const current=await legacyQuery();
                measurements.push(performance.now()-started);
                assert.equal(current.total,10000);
                assert.equal(current.risk_count,500);
            }
        }));
        measurements.sort((a,b)=>a-b);
        const legacyP95=measurements[Math.ceil(measurements.length*.95)-1];
        benchmarks.push({id:"legacy_audit_dashboard_cached_p95",status:legacyP95<2000?"pass":"fail",
            evidence:{rows:10000,requests:measurements.length,concurrency:4,p95_ms:Math.round(legacyP95),duration_threshold_ms:2000}});
        console.log(JSON.stringify({schema_version:1,checks:benchmarks,summary:{
            pass:benchmarks.filter(check=>check.status==="pass").length,fail:benchmarks.filter(check=>check.status==="fail").length}}));
        assert.ok(benchmarks.every(check=>check.status==="pass"));
    } finally {
        await db.close();
        await fixture.close();
    }
});
