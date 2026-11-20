import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {AesDeviceSecrets} from '../src/infrastructure/device-secrets.js';
test('device SK cipher interoperates with Python AESGCM and rejects tampering/AAD/digest changes',()=>{
  const secret=Buffer.alloc(32,7),crypto=new AesDeviceSecrets(secret),issued=crypto.issue();
  assert.match(issued.key,/^sk-[0-9a-f]{24}\.[0-9a-f]{64}$/);
  assert.equal(crypto.decrypt(issued.keyId,issued.ciphertext,issued.digest),issued.key);
  assert.throws(()=>crypto.decrypt('wrong',issued.ciphertext,issued.digest));
  assert.throws(()=>crypto.decrypt(issued.keyId,issued.ciphertext,'wrong'));
  const changed=Buffer.from(issued.ciphertext);changed[12]^=1;
  assert.throws(()=>crypto.decrypt(issued.keyId,changed,issued.digest));
  const program=`import sys,json\nfrom cryptography.hazmat.primitives.ciphers.aead import AESGCM\nv=json.load(sys.stdin)\nc=AESGCM(bytes.fromhex(v['secret']))\nb=bytes.fromhex(v['blob'])\nkey=c.decrypt(b[:12],b[12:],v['id'].encode()).decode()\nn=bytes(range(12))\nprint(json.dumps({'key':key,'blob':(n+c.encrypt(n,key.encode(),v['id'].encode())).hex()}))`;
  const result=JSON.parse(execFileSync('python3',['-B','-c',program],{encoding:'utf8',input:JSON.stringify({secret:secret.toString('hex'),blob:Buffer.from(issued.ciphertext).toString('hex'),id:issued.keyId})}));
  assert.equal(result.key,issued.key);assert.equal(crypto.decrypt(issued.keyId,Buffer.from(result.blob,'hex'),issued.digest),issued.key);
});
