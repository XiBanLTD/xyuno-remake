import test from 'node:test';
import assert from 'node:assert/strict';
import {securityAuditAdmin} from '../../src/api/security-audit/admin.js';
import type {SecurityAudit} from '../../src/business/security-audit/service.js';

test('record list and export accept realtime R0-R4 alongside cloud levels',async()=>{
 const received:string[]=[];
 const capture=async(_actor:unknown,filter:{risk_level:string})=>{received.push(filter.risk_level);return {};};
 const api={list:capture,exportRecords:capture} as unknown as SecurityAudit;
 for(const suffix of ['/records','/records/export']){
  const path='/admin/v1/product/security-audit'+suffix;
  const request=(level:string)=>({actor:{id:'root',role:'superadmin'},method:'GET',path,url:new URL('http://localhost'+path+'?risk_level='+level),body:{}});
  for(const level of ['','high','medium','low','none','R0','R1','R2','R3','R4']){
   await securityAuditAdmin(api,request(level));
   assert.equal(received.at(-1),level);
  }
  for(const level of ['R5','r4','unknown'])await assert.rejects(securityAuditAdmin(api,request(level)),{status:400,code:'invalid_query'});
 }
});
