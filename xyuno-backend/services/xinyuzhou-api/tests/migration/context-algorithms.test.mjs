import test from 'node:test';
import assert from 'node:assert/strict';
import cases from '../fixtures/context-baseline.mjs';
for(const fixture of cases)test('legacy context equivalence: '+fixture.name,async()=>{
 const module=await import(`../../backend/context/${fixture.module}.mjs`);
 let actual;
 try{actual={value:JSON.parse(JSON.stringify(module[fixture.fn](...structuredClone(fixture.args))))};}
 catch(error){actual={error:{status:error.status,code:error.code,message:error.message,details:error.details}};}
 assert.deepEqual(actual,fixture.expected);
});
