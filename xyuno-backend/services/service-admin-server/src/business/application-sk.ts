import {randomBytes} from 'node:crypto';
import type {Principal} from '../ports/bootstrap.js';
import type {ApplicationSkRepository,ApplicationSkStore,AppRow,DeviceRow,ApplicationSyncPort,RuntimeRouteConfiguration} from '../ports/application-sk.js';
import type {DeviceSecrets} from '../ports/device-secrets.js';
import {ManagementFailure} from './errors.js';
import {applicationName as name,applicationNumber as number,applicationBoolean as boolean,applicationConfig as config,applicationVoices as voices,applicationJson as json} from './application-sk-validation.js';
import {applicationConfigurations,resolveDevice,runtimeRoutes} from './application-sk-runtime.js';
export {applicationConfigurations} from './application-sk-runtime.js';
const supplied=(body:Record<string,any>,key:string,fallback:unknown)=>Object.hasOwn(body,key)?body[key]:fallback;
const fail=(kind:ConstructorParameters<typeof ManagementFailure>[0],message:string):never=>{throw new ManagementFailure(kind,message)};
const fields:Record<string,string[]>= {create_application:['dealer_id','name','config'],configure_application:['app_id','name','config','version','disabled'],delete_application:['app_id'],create_device:['app_id','name'],delete_device_key:['device_id'],reveal_device_key:['device_id'],configure_device:['device_id','app_id','name','disabled','overrides','expires_at','request_quota','concurrency','assignment_version']};
export class ApplicationSkService {
 constructor(private readonly repository:ApplicationSkRepository,private readonly secrets:DeviceSecrets,private readonly now=()=>Math.floor(Date.now()/1000),private readonly newId=()=>randomBytes(12).toString('hex')){}
 private console(actor:Principal){if(!['superadmin','dealer'].includes(actor.role))fail('forbidden','设备不能调用管理接口。');}
 private async owned(db:ApplicationSkStore,actor:Principal,id:unknown,device=false){this.console(actor);const row=device?await db.device(id):await db.app(id);if(!row||(actor.role!=='superadmin'&&row.dealer_id!==actor.id))return fail('not_found','资源不存在或不属于当前代理商。');if(device?(row as DeviceRow).deleted:(row as AppRow).deleted_at)fail('not_found',device?'该 SK 已删除。':'应用不存在或已删除。');return row;}
 private async plan(db:ApplicationSkStore,id:unknown,active=false){const p=await db.plan(id);if(!p)return fail('not_found','代理商不存在。');if(active&&(p.disabled||(p.expires_at&&p.expires_at<=this.now())))fail('forbidden','代理商权益已到期或被停用。');return p;}
 private async checkVoices(db:ApplicationSkStore,dealer:string,c:Record<string,unknown>){for(const code of voices(c)){const v=await db.voice(code);if(v.pending)fail('conflict','音色专属配置正在清理或结果待核实，暂不能加入公共APP。');if(v.creator_id&&((dealer!=='root'&&!['root',dealer].includes(v.creator_id))||v.state!=='completed'))fail('forbidden','应用只能使用公共音色或所属管理员注册成功的音色。');}}
 async mutate(actor:Principal,input:unknown):Promise<Record<string,unknown>>{this.console(actor);if(!input||typeof input!=='object'||Array.isArray(input))return fail('invalid','请求必须是对象。');const b=input as Record<string,any>,action=b.action as string;if(action==='rotate_device_key')return fail('invalid','SK 创建后不可修改或重发，只能查看、删除或新增。');if(typeof action!=='string'||!Object.hasOwn(fields,action)||Object.keys(b).some(k=>k!=='action'&&!fields[action]!.includes(k)))return fail('invalid','不支持的操作或字段。终端设备不再创建用户账号。');if('request_quota'in b&&b.request_quota!==0)return fail('invalid','当前不设置 SK 数量或请求额度限制。');return this.repository.transaction(async db=>{let target:string;let result:Record<string,unknown>={};
 if(action==='create_application'){const dealer=supplied(b,'dealer_id',actor.id);if(actor.role!=='superadmin'&&dealer!==actor.id)fail('not_found','代理商不存在。');const p=await this.plan(db,dealer,true);if(await db.appCount(dealer)>=p.max_apps)fail('conflict','代理商应用名额已用完。');target='pa_'+this.newId();const c=config(supplied(b,'config',{}));await this.checkVoices(db,dealer,c);await db.insertApp({id:target,dealer_id:dealer,name:name(b.name),config:json(c),disabled:0,deleted_at:0,version:1});result.app_id=target;
 }else if(action==='configure_application'||action==='delete_application'){const a=await this.owned(db,actor,b.app_id) as AppRow;target=a.id;if(action==='delete_application'){const n=await db.deviceCount(target);if(n)fail('conflict',`应用仍绑定 ${n} 个 SK，请先换绑或删除这些 SK。`);await db.updateApp({...a,disabled:1,deleted_at:this.now(),version:a.version+1});result={app_id:target,deleted:true};}else{if(!Number.isInteger(b.version)||b.version!==a.version)fail('conflict','应用版本已改变，请刷新后保存。');const c=config(supplied(b,'config',JSON.parse(a.config)));await this.checkVoices(db,a.dealer_id,c);const n=name(supplied(b,'name',a.name)),d='disabled'in b?boolean(b.disabled):a.disabled;const canonical=(x:any):string=>x instanceof Number?json(x.valueOf()):x&&typeof x==='object'&&!Array.isArray(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':Array.isArray(x)?'['+x.map(canonical).join(',')+']':json(x);if(n===a.name&&d===a.disabled&&canonical(c)===canonical(JSON.parse(a.config)))return {app_id:target,unchanged:true};if(await db.pending(target))fail('conflict','应用配置正在同步或结果待核实，请完成后再修改。');await db.updateApp({...a,name:n,disabled:d,config:json(c),version:a.version+1});result.app_id=target;}
 }else if(action==='create_device'){const a=await this.owned(db,actor,b.app_id) as AppRow;await this.plan(db,a.dealer_id,true);if(a.disabled)fail('conflict','不能向停用的应用添加设备。');target='dev_'+this.newId();await db.insertDevice({id:target,dealer_id:a.dealer_id,app_id:a.id,name:name(b.name),overrides:'{}',disabled:0,expires_at:0,request_quota:0,assignment_version:1,deleted:false});const k=this.secrets.issue();await db.issue(target,k,this.now()+3650*86400);result={device_id:target,issued_sk:k.key,key_id:k.keyId};
 }else{const d=await this.owned(db,actor,b.device_id,true) as DeviceRow;target=d.id;if(action==='delete_device_key'){await db.deleteDevice(target,this.now());result.deleted=true;}else if(action==='reveal_device_key'){const k=await db.key(target);if(!k?.ciphertext)return fail('conflict','此旧 SK 缺少原文备份，原值未改变。设备使用原 SK 成功认证后会自动补存，此后可随时查看。');try{result={issued_sk:this.secrets.decrypt(k.id,k.ciphertext,k.digest),key_id:k.id};}catch{return fail('unavailable','SK 解密失败，请检查数据库对应的加密密钥备份。');}}else{if(!Number.isInteger(b.assignment_version)||b.assignment_version!==d.assignment_version)fail('conflict','设备配置已改变，请刷新后保存。');if('concurrency'in b&&b.concurrency!==1)fail('invalid','每个 SK 的并发固定为 1，不可调整。');const a=await this.owned(db,actor,supplied(b,'app_id',d.app_id)) as AppRow;if(a.dealer_id!==d.dealer_id)fail('forbidden','设备不能跨代理商转移应用。');let c=config(supplied(b,'overrides',JSON.parse(d.overrides)),true);if(c.timbre_code&&!voices(JSON.parse(a.config)).includes(c.timbre_code as string)){if('overrides'in b)fail('invalid','设备默认音色必须在绑定 APP 的可选音色内。');c={};}const p=await this.plan(db,d.dealer_id),expiry=number(supplied(b,'expires_at',d.expires_at),4102444800);if(p.expires_at&&expiry>p.expires_at&&'expires_at'in b)fail('invalid','设备有效期不能超过代理商权益有效期。');await db.updateDevice({...d,app_id:a.id,name:name(supplied(b,'name',d.name)),overrides:json(c),disabled:'disabled'in b?boolean(b.disabled):d.disabled,expires_at:expiry,request_quota:number(supplied(b,'request_quota',d.request_quota)),assignment_version:d.assignment_version+1});}result.device_id=target;}
 await db.audit(actor.id,action,target);return result;});}
 async mutateAccess(actor:Principal,input:unknown,sync:ApplicationSyncPort):Promise<Record<string,unknown>> {
  return sync.withAdmission(async()=>{
   const body=input as Record<string,unknown>|null;
   if(sync.active()&&body&&typeof body==='object'&&!Array.isArray(body)&&body.action==='configure_application')fail('conflict','已有配置更新正在进行，请完成后再保存应用配置。');
   const result=await this.mutate(actor,input);
   if(!body||!['create_application','configure_application'].includes(String(body.action)))return result;
   const app=await this.application(actor,result.app_id as string);
   if(result.unchanged)return {...result,sync_skipped:'unchanged'};
   if(app.disabled)return {...result,sync_skipped:'disabled'};
   try{result.sync=await sync.start({action:'provision',app_id:app.id},actor);}
   catch(error){result.sync_error=error instanceof ManagementFailure?error.message:'无法启动上游同步，请在原应用上重试同步。';}
   return result;
  });
 }
 async view(actor:Principal){this.console(actor);return this.repository.read(async db=>{
  const dealer=actor.role==='superadmin'?undefined:actor.id,applications=[],devices=[],accounts=[];
  for(const app of await db.listApps(dealer)){const c=JSON.parse(app.config),routes=(await db.routes(app.id,false)).map(({app_id,...r})=>r);applications.push({...app,config:c,device_count:await db.deviceCount(app.id),routes,configurations:applicationConfigurations(app.id,c,routes,await db.routes(app.id,true))});}
  for(const device of await db.listDevices(dealer)){const {deleted,...row}=device;devices.push({...row,concurrency:1,overrides:JSON.parse(device.overrides),keys:await db.listKeys(device.id,true)});}
  for(const account of await db.listAccounts(dealer))accounts.push({...account,plan:await this.plan(db,account.id),keys:await db.listKeys(account.id as string,false)});
  return {accounts,applications,devices};
 });}
 async application(actor:Principal,id:string){return this.repository.read(async db=>{const a=await this.owned(db,actor,id) as AppRow,c=JSON.parse(a.config),routes=await db.routes(id,false);return {...a,config:c,routes,configurations:applicationConfigurations(id,c,routes,await db.routes(id,true))};});}
 async resolve(key:unknown=null,keyId:unknown=null){return this.repository.read(db=>resolveDevice(db,this.secrets,this.now(),key,keyId));}
 async runtimeRoutes(key:unknown,configurationId:unknown,settings:RuntimeRouteConfiguration){
  if(typeof configurationId!=='string'||!configurationId)fail('invalid','需要有效的配置编号。');
  return runtimeRoutes(await this.resolve(key),configurationId as string,settings);
 }
}
