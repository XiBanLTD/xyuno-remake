import test from 'node:test';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {parseRequestJson} from '../src/api/request-body.js';import {object,pythonJson,parsePythonJson,pythonEqual,appFields} from '../src/business/synchronization/values.js';
import {ReentrantAdmissionLock} from '../src/infrastructure/admission-lock.js';
test('Python operation JSON and fingerprints retain float type, exponent, negative zero, nonfinite and Unicode',()=>{
 const literals=['1.0','-0.0','1e-5','1e-4','1e16','1e15','NaN','Infinity','-Infinity','1.2345678901234567','9007199254740993','{"中文":[1.0,-0.0,NaN,Infinity,1e-7],"😀":"x","a":true}'];
 for(const literal of literals){const value=parseRequestJson(literal),old=execFileSync('python3',['-B','-c','import json,sys;print(json.dumps(json.loads(sys.argv[1]),sort_keys=True,ensure_ascii=False))',literal],{encoding:'utf8'}).trim();assert.equal(pythonJson(value),old,literal);assert.equal(pythonJson(parsePythonJson(pythonJson(value))),old,'persistence roundtrip '+literal);assert.equal(createHash('sha256').update(pythonJson(value)).digest('hex'),createHash('sha256').update(old).digest('hex'));}
 assert(pythonEqual({x:1},{x:new Number(1)}));assert(pythonEqual([true],[1]));assert(!pythonEqual(NaN,NaN));
 assert.equal(object(parseRequestJson('1.0')),false);assert.throws(()=>appFields({fields:parseRequestJson('1.0')}));assert.equal(pythonJson(appFields({fields:{llm_variable:parseRequestJson('{"value":1.0}')}})), '{"llm_variable": {"value": 1.0}}');
});
test('sync background work cannot inherit the caller admission ownership; explicit save-to-start nesting remains reentrant',async()=>{
 const lock=new ReentrantAdmissionLock(),events:string[]=[];let job:Promise<void>|undefined;
 await lock.run(async()=>{events.push('save');await lock.run(async()=>{events.push('start');});job=lock.background(()=>lock.run(async()=>{events.push('finish');}));await new Promise(r=>setTimeout(r,20));assert.deepEqual(events,['save','start']);});
 await job;assert.deepEqual(events,['save','start','finish']);
});
