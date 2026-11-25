import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {execFileSync} from 'node:child_process'
import {X509Certificate} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import assert from 'node:assert/strict'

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

// Inspect encoded tar permissions before extracting generated secret material. Never
// return or log member bodies: failed test assertions must not print private keys.
export function extractGeneratedBundle(archive,destination) {
  const tar=gunzipSync(archive,{maxOutputLength:4*1024*1024})
  const entries=[]
  const string=(block,start,length)=>block.subarray(start,start+length).toString().replace(/\0.*$/s,'')
  for(let offset=0;offset+512<=tar.length;) {
    const header=tar.subarray(offset,offset+512)
    if(header.every(byte=>byte===0)) break
    const size=parseInt(string(header,124,12).trim(),8)||0
    const mode=parseInt(string(header,100,8).trim(),8)
    const prefix=string(header,345,155),leaf=string(header,0,100)
    const name=(prefix?prefix+'/':'')+leaf
    const type=String.fromCharCode(header[156])
    assert.ok(Number.isSafeInteger(size)&&size>=0&&offset+512+size<=tar.length,'valid tar member size')
    if(type!=='x'&&type!=='g') {
      assert.ok(['0','\0','5'].includes(type),'generated bundle must contain only regular files and directories')
      const target=path.resolve(destination,name)
      assert.ok(target===path.resolve(destination)||target.startsWith(path.resolve(destination)+path.sep),'bundle member stays inside extraction directory')
      if(type==='5') fs.mkdirSync(target,{recursive:true,mode:0o700})
      else {
        assert.ok(!entries.some(entry=>entry.name===name),'bundle member names are unique')
        fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700})
        fs.writeFileSync(target,tar.subarray(offset+512,offset+512+size),{mode:mode&0o777,flag:'wx'})
        entries.push({name,path:target,mode})
      }
    }
    offset+=512+Math.ceil(size/512)*512
  }
  return entries
}
