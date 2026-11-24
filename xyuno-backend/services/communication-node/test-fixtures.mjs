import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {execFileSync} from 'node:child_process'
import {X509Certificate} from 'node:crypto'

export async function serve(s, port=0) {
  await new Promise((resolve,reject)=>s.once('error',reject).listen(port,'127.0.0.1',resolve))
  return s.address().port
}
export async function freePort() {
  const s=http.createServer()
  const p=await serve(s)
  await new Promise(resolve=>s.close(resolve))
  return p
}
export function createPKI(dir) {
  const file = name => path.join(dir,name)
  function openssl(...args) {execFileSync('openssl',args,{cwd:dir,stdio:'pipe'})}
  function issueCA(name) {
    openssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN='+name,'-keyout',name+'.key','-out',name+'.pem')
  }
  const certs={}
  function issue(name,ca) {
    openssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-subj','/CN='+name,'-keyout',name+'.key','-out',name+'.csr')
    fs.writeFileSync(file('ext'),'subjectAltName=DNS:'+name+'.test\nextendedKeyUsage=clientAuth,serverAuth\n')
    openssl('x509','-req','-in',name+'.csr','-CA',ca+'.pem','-CAkey',ca+'.key','-CAcreateserial','-days','1','-extfile','ext','-out',name+'.pem')
    fs.chmodSync(file(name+'.key'),0o600)
    certs[name]={cert:file(name+'.pem'),key:file(name+'.key')}
    return new X509Certificate(fs.readFileSync(certs[name].cert)).fingerprint256.replaceAll(':','').toLowerCase()
  }
  issueCA('data-ca'); issueCA('control-ca')
  return {file,certs,issue}

}
