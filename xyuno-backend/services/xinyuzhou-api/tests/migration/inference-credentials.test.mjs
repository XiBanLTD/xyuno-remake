import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,statSync,chmodSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {serviceCredential} from '../../src/infrastructure/inference/credentials.js';
test('credential generation, reopen, authenticated encryption and private permissions stay compatible',t=>{
 const dir=mkdtempSync(join(tmpdir(),'xyuno-credential-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'private','token');const first=serviceCredential(file),bytes=readFileSync(file);
 assert.equal(statSync(file).mode&0o077,0);assert.match(first.token,/^[a-f0-9]{64}$/);
 const second=serviceCredential(file);assert.equal(second.token,first.token);assert.deepEqual(readFileSync(file),bytes);
 const sealed=first.seal('供应商-key-秘密');assert.equal(second.open(sealed),'供应商-key-秘密');assert.notEqual(first.seal('供应商-key-秘密'),sealed);
 const tampered=Buffer.from(sealed,'base64');tampered[15]^=1;assert.throws(()=>second.open(tampered.toString('base64')));
 chmodSync(file,0o644);assert.throws(()=>serviceCredential(file),/must be private/);
 chmodSync(file,0o600);writeFileSync(file,'not-a-service-token');assert.throws(()=>serviceCredential(file),/Invalid service credential/);
});

test('nullable stored credential preserves the native decoder failure without a fallback',()=>{
 const dir=mkdtempSync(join(tmpdir(),'credential-null-'));
 try {
  const codec=serviceCredential(join(dir,'token'));
  let native;try{Buffer.from(null,'base64')}catch(error){native=error}
  assert.throws(()=>codec.open(null),error=>error.constructor===native.constructor&&error.code===native.code);
 } finally {rmSync(dir,{recursive:true,force:true})}
});
