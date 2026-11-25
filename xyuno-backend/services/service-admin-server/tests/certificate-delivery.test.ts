import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,createPrivateKey,createPublicKey} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {ProtectedCertificateDeliveries} from '../src/infrastructure/certificate-delivery.js';
import {fakeCertificateAdapter} from './helpers/certificate-delivery.js';


test('private certificate delivery stays out of JSON, serializes retry downloads and removes expired material after restart',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'xyuno-delivery-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let issued=0;const options={directory:path.join(root,'deliveries'),retentionMs:1000};
  const store=new ProtectedCertificateDeliveries(options,fakeCertificateAdapter('a',()=>issued++),fakeCertificateAdapter('b',()=>issued++));
  const request={id:randomUUID(),actor:'operator',client_id:randomUUID(),node_id:'client-one',environment:'test',address:'10.0.0.10',servername:'client.test'};
  const prepared=await store.prepare(request);
  assert.equal(JSON.stringify(prepared).includes('PRIVATE KEY'),false);
  assert.equal(fs.statSync(options.directory).mode&0o077,0);
  const folder=path.join(options.directory,request.id);
  const publicKeys=[];
  for(const purpose of ['data','control']){
    const keyFile=path.join(folder,purpose+'.key');assert.equal(fs.statSync(keyFile).mode&0o777,0o600);
    publicKeys.push(createPublicKey(createPrivateKey(fs.readFileSync(keyFile))).export({type:'spki',format:'der'}));
  }
  assert.equal(publicKeys[0]!.equals(publicKeys[1]!),false,'the two private identities must be independent');
  assert.deepEqual(await store.prepare(request),prepared);assert.equal(issued,2,'same delivery never generates or signs again');
  await assert.rejects(store.inspect(request.id,'other-admin',request.client_id),{status:403});
  const results=await Promise.all(['first','second'].map(value=>store.archive(request.id,request.actor,request.client_id,{'README.txt':value,'configure.sh':'#!/bin/sh\nexit 0\n'})));
  for(let i=0;i<results.length;i++){
    const contents=execFileSync('tar',['-xOzf','-','README.txt'],{input:results[i]});
    assert.equal(contents.toString(),i?'second':'first','concurrent retries each produce a complete consistent archive');
  }
  const brokenTar=path.join(root,'broken-tar.sh');
  fs.writeFileSync(brokenTar,'#!/bin/sh\nprintf SENSITIVE_ARCHIVE_FRAGMENT\nexit 1\n',{mode:0o700});
  const broken=new ProtectedCertificateDeliveries({...options,tarPath:brokenTar},fakeCertificateAdapter('a'),fakeCertificateAdapter('b'));
  await assert.rejects(broken.archive(request.id,request.actor,request.client_id,{'README.txt':'public'}),(error:unknown)=>{
    const failure=error as Error & {stdout?:unknown;cause?:unknown};
    assert.equal(failure.stdout,undefined);assert.equal(failure.cause,undefined);
    assert.equal(JSON.stringify(failure).includes('SENSITIVE_ARCHIVE_FRAGMENT'),false);
    return failure.message.includes('重新下载');
  });
  // A new process schedules cleanup from the private manifest even without a subsequent download.
  new ProtectedCertificateDeliveries(options,fakeCertificateAdapter('a'),fakeCertificateAdapter('b'));
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(prepared.expires_at)-Date.now())+80));
  assert.equal(fs.existsSync(folder),false);
  await assert.rejects(store.inspect(request.id,request.actor,request.client_id),{status:410});
});
