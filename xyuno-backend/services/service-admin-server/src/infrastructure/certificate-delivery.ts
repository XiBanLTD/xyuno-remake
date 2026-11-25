import { mkdirSync, statSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile, readFile, rename, rm, stat, chmod } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ConnectionError } from '../business/connection-profiles.js';
import type { ConnectionOnboardingAdapter } from '../ports/connection-onboarding.js';
import type { CertificateDeliveryRequest, CertificateDeliveryStore, PreparedCertificateDelivery } from '../ports/certificate-delivery.js';

const run=promisify(execFile);
interface Manifest extends CertificateDeliveryRequest {
  expires_at:string;
  result?:PreparedCertificateDelivery;
}
export interface CertificateDeliveryOptions { directory:string; retentionMs?:number; opensslPath?:string; tarPath?:string }
const missing=()=>new ConnectionError(410,'DELIVERY_EXPIRED','部署包不存在或已过期，请明确重新生成后下载。');
/** Private keys live only in a private, time-limited local directory, never in returned DTOs. */
export class ProtectedCertificateDeliveries implements CertificateDeliveryStore {
  private readonly retention:number;
  private readonly archives=new Map<string,Promise<void>>();
  private readonly timers=new Map<string,ReturnType<typeof setTimeout>>();
  constructor(private readonly options:CertificateDeliveryOptions,private readonly data:ConnectionOnboardingAdapter,private readonly control:ConnectionOnboardingAdapter){
    if(!isAbsolute(options.directory))throw Error('Certificate delivery directory must be absolute');
    this.retention=options.retentionMs??30*60*1000;
    if(!Number.isInteger(this.retention)||this.retention<1000||this.retention>60*60*1000)throw Error('Invalid certificate delivery retention');
    mkdirSync(options.directory,{recursive:true,mode:0o700});
    if((statSync(options.directory).mode&0o077)!==0)throw Error('Certificate delivery directory must be private');
    for(const id of readdirSync(options.directory)){
      if(!/^[a-f0-9-]{36}$/.test(id))continue;
      let manifest:Manifest;
      try{manifest=JSON.parse(readFileSync(join(options.directory,id,'manifest.json'),'utf8'));}
      catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
      this.schedule(id,manifest.expires_at);
    }
  }
  private directory(id:string){
    if(!/^[a-f0-9-]{36}$/.test(id))throw missing();
    return join(this.options.directory,id);
  }
  private schedule(id:string,expires:string){
    if(this.timers.has(id))return;
    const delay=Date.parse(expires)-Date.now();
    if(!Number.isFinite(delay))throw Error('Invalid private material expiry');
    const timer=setTimeout(()=>{this.timers.delete(id);void rm(this.directory(id),{recursive:true,force:true}).catch((error:NodeJS.ErrnoException)=>{console.warn('communication_delivery_cleanup_failed',{delivery_id:id,code:error.code??'UNKNOWN'});});},Math.max(0,delay));
    timer.unref();this.timers.set(id,timer);
  }
  private async manifest(id:string,actor:string,clientId:string){
    let value:Manifest;
    try{value=JSON.parse(await readFile(join(this.directory(id),'manifest.json'),'utf8'));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw missing();throw error;}
    if(value.actor!==actor||value.client_id!==clientId)throw new ConnectionError(403,'FORBIDDEN','仅生成此部署包的管理员可在保留期内下载。');
    if(Date.parse(value.expires_at)<=Date.now()){
      await rm(this.directory(id),{recursive:true,force:true});throw missing();
    }
    this.schedule(id,value.expires_at);return value;
  }
  async prepare(request:CertificateDeliveryRequest){
    const folder=this.directory(request.id);
    try{await mkdir(folder,{mode:0o700});}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
      const existing=await this.inspect(request.id,request.actor,request.client_id);
      if(existing)return existing;
      throw new ConnectionError(409,'OPERATION_UNKNOWN','原密钥生成结果尚未确认，未重复生成。');
    }
    const manifest:Manifest={...request,expires_at:new Date(Date.now()+this.retention).toISOString()};
    await writeFile(join(folder,'manifest.json'),JSON.stringify(manifest),{mode:0o600,flag:'wx'});
    this.schedule(request.id,manifest.expires_at);
    const generated:Partial<PreparedCertificateDelivery>={};
    for(const purpose of ['data','control'] as const){
      await run(this.options.opensslPath??'openssl',['req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes',
        '-keyout',join(folder,purpose+'.key'),'-out',join(folder,purpose+'.csr'),'-subj','/CN='+request.node_id,
        '-addext','subjectAltName=DNS:'+request.servername+',IP:'+request.address],{timeout:10000,maxBuffer:65536});
      // OpenSSL follows the parent process umask; explicitly seal the generated key before any read/delivery.
      await chmod(join(folder,purpose+'.key'),0o600);
      const pem=await readFile(join(folder,purpose+'.csr'),'utf8');
      generated[purpose]=await (purpose==='data'?this.data:this.control).certificate({action:'issue',pem,node_id:request.node_id,environment:request.environment,address:request.address,servername:request.servername});
    }
    const result:PreparedCertificateDelivery={id:request.id,expires_at:manifest.expires_at,data:generated.data!,control:generated.control!};
    if(result.data.public_key_fingerprint===result.control.public_key_fingerprint)throw Error('Generated data/control keys must differ');
    manifest.result=result;
    await writeFile(join(folder,'manifest.next'),JSON.stringify(manifest),{mode:0o600,flag:'wx'});
    await rename(join(folder,'manifest.next'),join(folder,'manifest.json'));
    return result;
  }
  async inspect(id:string,actor:string,clientId:string){
    return (await this.manifest(id,actor,clientId)).result;
  }
  async archive(id:string,actor:string,clientId:string,publicFiles:Record<string,string>){
    const action=(this.archives.get(id)??Promise.resolve()).then(()=>this.archiveNow(id,actor,clientId,publicFiles));
    // Keep the queue usable after an error while propagating that error to its original caller.
    const tail=action.then(()=>undefined,()=>undefined);this.archives.set(id,tail);
    try{return await action;}finally{if(this.archives.get(id)===tail)this.archives.delete(id);}
  }
  private async archiveNow(id:string,actor:string,clientId:string,publicFiles:Record<string,string>){
    const manifest=await this.manifest(id,actor,clientId);
    if(!manifest.result)throw new ConnectionError(409,'OPERATION_UNKNOWN','原部署包尚未生成完毕。');
    const folder=this.directory(id);
    for(const [name,value] of Object.entries(publicFiles)){
      if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)||name.endsWith('.key')||name.startsWith('manifest'))throw Error('Invalid public package filename');
      await writeFile(join(folder,name),value,{mode:0o600});
    }
    for(const name of ['data.key','control.key'])if(((await stat(join(folder,name))).mode&0o077)!==0)throw Error('Unsafe generated key permissions');
    let archive:Awaited<ReturnType<typeof run>>;
    try{archive=await run(this.options.tarPath??'tar',['-czf','-','-C',folder,'data.key','control.key',...Object.keys(publicFiles)],{encoding:'buffer',maxBuffer:2*1024*1024,timeout:10000,env:{...process.env,COPYFILE_DISABLE:'1'}});}
    catch{throw new ConnectionError(503,'DELIVERY_BUILD_FAILED','部署包暂时生成失败，请在保留期内重新下载。');}
    // Expiry and ownership are checked again after archive creation, before any private bytes leave this adapter.
    await this.manifest(id,actor,clientId);
    return Buffer.isBuffer(archive.stdout)?archive.stdout:Buffer.from(archive.stdout);
  }
}
