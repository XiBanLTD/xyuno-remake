import test from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage} from 'node:http';
import {handleAdminAuth} from '../src/api/admin-auth.js';
import type {AdminAuthService} from '../src/business/admin-auth.js';
import {ManagementFailure} from '../src/business/errors.js';
const service={config:()=>({token:true})} as unknown as AdminAuthService;
function request(origin:string,host=new URL(origin).host,site='same-origin') {
 return {url:'/api/admin-auth/config',method:'GET',headers:{origin,host,'x-xyuno-business-session':'1','sec-fetch-site':site},socket:{remoteAddress:'127.0.0.1'}} as unknown as IncomingMessage;
}
for(const origin of ['http://localhost:22801','http://127.0.0.1:22801','http://v1.localhost:22801','https://admin.example.com']) {
 test('browser management allows exact same origin '+origin,async()=>assert.deepEqual(await handleAdminAuth(request(origin),service),{token:true}));
}
for(const [origin,host,site] of [
 ['http://localhost.evil:22801','localhost.evil:22801','same-origin'],
 ['http://v1.localhost.evil:22801','v1.localhost.evil:22801','same-origin'],
 ['http://v1.localhost:22801','v0.localhost:22801','same-origin'],
 ['http://v1.localhost:22801','v1.localhost:22801','cross-site'],
 ['http://v1.localhost:22801/path','v1.localhost:22801','same-origin'],
])test('browser management rejects '+origin+' '+host+' '+site,async()=>assert.rejects(()=>handleAdminAuth(request(origin,host,site),service),(e:unknown)=>e instanceof ManagementFailure && e.kind==='forbidden'));
