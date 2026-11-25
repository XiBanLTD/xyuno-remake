import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createCommunicationOnboarding } from '../src/infrastructure/communication-onboarding.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xyuno-onboarding-test-'));
  const file = (name: string) => path.join(dir, name);
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  openssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','2','-subj','/CN=test-root','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout','ca.key','-out','ca.pem');
  fs.chmodSync(file('ca.key'),0o600);
  function csr(name: string, san = 'DNS:client.test,IP:127.0.0.1') {
    openssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-subj','/CN='+name,'-addext','subjectAltName='+san,'-keyout',name+'.key','-out',name+'.csr');
    fs.chmodSync(file(name+'.key'),0o600);
    return fs.readFileSync(file(name+'.csr'),'utf8');
  }
  return {dir,file,openssl,csr};
}
async function serve(server: http.Server | https.Server) {
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  return (server.address() as {port:number}).port;
}
test('CSR issuance and trusted chain import bind public identity; diagnostics require enrolled pin before credentials',async t=>{
  const {dir,file,openssl,csr}=setup();
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const config={allowLoopback:true,timeoutMs:300,ca:{certFile:file('ca.pem'),keyFile:file('ca.key')}};
  const adapter=createCommunicationOnboarding(config);
  const pem=csr('client');
  const request={action:'issue' as const,pem,node_id:'client-one',environment:'test',servername:'client.test',address:'127.0.0.1'};
  const issued=await adapter.certificate(request);
  assert.equal(issued.public_key_fingerprint?.length,64);
  assert.equal(issued.certificate.fingerprint256.length,64);
  assert.match(issued.certificate_pem,/BEGIN CERTIFICATE/);
  assert.doesNotMatch(JSON.stringify(issued),/PRIVATE KEY/);
  const imported=await adapter.certificate({...request,action:'import',pem:issued.chain_pem});
  assert.equal(imported.certificate_ref,issued.certificate_ref);
  await assert.rejects(adapter.certificate({...request,pem:fs.readFileSync(file('client.key'),'utf8')}),/私钥/);
  await assert.rejects(adapter.certificate({...request,pem:csr('extra','DNS:client.test,DNS:evil.test')}),/SAN/);
  await assert.rejects(adapter.certificate({...request,action:'import',pem:fs.readFileSync(file('ca.pem'),'utf8')}),/节点证书/);
  await assert.rejects(adapter.certificate({...request,action:'import',servername:'wrong.test',pem:issued.certificate_pem}),/SAN/);
  assert.throws(()=>createCommunicationOnboarding().validateTarget({address:'127.0.0.1',port:18443,servername:'client.test'}));
  for(const address of ['169.254.169.254','0.0.0.0','224.0.0.1','::','fe80::1','::ffff:169.254.169.254']) assert.throws(()=>adapter.validateTarget({address,port:18443,servername:'client.test'}));
  assert.equal(adapter.validateTarget({address:'10.12.1.9',port:18443,servername:'client.test'}).address,'10.12.1.9');
  fs.writeFileSync(file('client.pem'),issued.certificate_pem);
  const token='test-token-that-never-leaves-before-pin-check';
  fs.writeFileSync(file('token'),token,{mode:0o600});
  let requests=0,status=200,response='protocol';
  const server=https.createServer({cert:issued.certificate_pem,key:fs.readFileSync(file('client.key')),ca:fs.readFileSync(file('ca.pem')),requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3'},(req,res)=>{
    requests++;assert.equal(req.url,'/internal/v1/communication-check');assert.equal(req.headers.authorization,'Bearer '+token);
    res.statusCode=status;
    res.end(response==='protocol'?JSON.stringify({code:'ok',data:{service:'client',protocol:'mtls-proxy-v1'}}):response);
  });
  t.after(()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections()}));
  const port=await serve(server);
  const probe=createCommunicationOnboarding({...config,probe:{certFile:file('client.pem'),keyFile:file('client.key'),caFile:file('ca.pem'),tokenFile:file('token')}});
  const target={address:'127.0.0.1',port,servername:'client.test'};
  const unpinned=await probe.diagnose(target);
  assert.equal(unpinned.layers.tcp.status,'passed');assert.equal(unpinned.layers.application.code,'CERTIFICATE_PIN_NOT_ENROLLED');assert.equal(requests,0);
  const wrong=await probe.diagnose({...target,expectedFingerprint:'0'.repeat(64)});
  assert.equal(wrong.layers.tls.code,'CERTIFICATE_PIN_MISMATCH');assert.equal(requests,0);
  const enrolled={...target,expectedFingerprint:issued.certificate.fingerprint256};
  assert.equal((await probe.diagnose(enrolled)).layers.application.status,'passed');
  for(const [code,expected] of [[401,'APPLICATION_UNAUTHENTICATED'],[403,'APPLICATION_FORBIDDEN'],[404,'APPLICATION_PROBE_UNSUPPORTED'],[503,'APPLICATION_SERVER_ERROR']] as const) {
    status=code;assert.equal((await probe.diagnose(enrolled)).layers.application.code,expected);
  }
  status=200;response='not-json';assert.equal((await probe.diagnose(enrolled)).layers.application.code,'APPLICATION_INVALID_JSON');
  response='x'.repeat(17000);assert.equal((await probe.diagnose(enrolled)).layers.application.code,'APPLICATION_RESPONSE_TOO_LARGE');
  const plain=http.createServer();const closed=await serve(plain);await new Promise<void>(resolve=>plain.close(()=>resolve()));
  const refused=await probe.diagnose({...enrolled,port:closed});assert.equal(refused.layers.tcp.code,'ECONNREFUSED');assert.equal(refused.layers.tls.status,'skipped');
  // A provided intermediate participates in path building but never becomes a trust root.
  csr('intermediate','DNS:intermediate.test');
  fs.writeFileSync(file('intermediate.ext'),'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n');
  openssl('x509','-req','-in','intermediate.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial','99','-days','1','-extfile','intermediate.ext','-out','intermediate.pem');
  csr('leaf');fs.writeFileSync(file('leaf.ext'),'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth,serverAuth\nsubjectAltName=DNS:client.test,IP:127.0.0.1\n');
  openssl('x509','-req','-in','leaf.csr','-CA','intermediate.pem','-CAkey','intermediate.key','-set_serial','100','-days','1','-extfile','leaf.ext','-out','leaf.pem');
  await assert.rejects(adapter.certificate({...request,action:'import',pem:fs.readFileSync(file('leaf.pem'),'utf8')}),/证书链/);
  const chained=await adapter.certificate({...request,action:'import',pem:fs.readFileSync(file('leaf.pem'),'utf8')+fs.readFileSync(file('intermediate.pem'),'utf8')});
  assert.match(chained.chain_pem,/BEGIN CERTIFICATE/);
});
