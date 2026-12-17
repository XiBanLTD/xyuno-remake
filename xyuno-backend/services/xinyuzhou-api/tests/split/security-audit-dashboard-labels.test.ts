import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardCategories,dashboardLabels} from '../../src/data/security-audit/dashboard-filter.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import type {AuditRecord,AuditStore} from '../../src/business/ports/security-audit.js';
test('realtime JSON detector labels populate overall labels without parsing content or empty historical arrays',()=>{
 const row={raw:{source:'realtime_guardrail',content:'secret'},risk_level:'R4',labels:'["暴力","暴力","nonLabel"]'} as unknown as AuditRecord;
 assert.deepEqual(dashboardLabels(row,[]),['暴力']);
 assert.deepEqual(dashboardLabels({...row,raw:{},labels:'[]'},['[]']),[]);
 assert.deepEqual(dashboardLabels({...row,risk_level:null},[]),[]);
});
test('superadmin tenant narrowing preserves settings state while passing narrowed tenant scope',async()=>{
 let scope:unknown;
 const state={status:'idle'};
 const store={read:async()=>state,statistics:async()=>({}),dashboard:async(s:unknown)=>{scope=s;return {total:0,risk_count:0,linked_count:0,stages:[]};}} as unknown as AuditStore;
 const service=new SecurityAudit(store,{configured:()=>false,read:async()=>{throw Error('unexpected upstream');}});
 const result=await service.dashboard({id:'root',role:'superadmin'},'all','all',undefined,undefined,{tenant_id:'a',audit_source:'realtime'});
 assert.equal(result.state,state);
 assert.deepEqual(scope,{superadmin:false,include_risk_profile:true,tenant_id:'a'});
});

test('structured historical labels expose certified labels rather than JSON fragments',()=>{
 const row={raw:{},risk_level:'high',labels:'[{"label":"暴力风险","riskLevel":"high"}]'} as unknown as AuditRecord;
 assert.deepEqual(dashboardLabels(row,['[{"label":"暴力风险"','"riskLevel":"high"}]']),['暴力风险']);
 assert.deepEqual(dashboardLabels({...row,labels:'[{"label":"unknown"}]'},[]),[]);
 assert.deepEqual(dashboardLabels({...row,labels:'[{"label":"broken"'},['[{"label":"broken"']),[]);
 assert.deepEqual(dashboardLabels({...row,labels:'暴力,广告'},['暴力','广告']),['暴力','广告']);
 assert.deepEqual(dashboardLabels({...row,labels:null},[]),[]);
});

test('category union is independent of top five and never guesses content',()=>{
 assert.deepEqual(dashboardCategories(['暴力','暴力风险','sexual','未成年人安全','政治敏感','恐怖主义','自伤','广告']),['violence','sexual','minor','political','terrorism','self_harm','other']);
 assert.deepEqual(dashboardCategories([]),[]);
 assert.deepEqual(dashboardCategories(['unknown','含有暴力的原文']),['other']);
});
