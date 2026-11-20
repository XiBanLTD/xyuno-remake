import {parsePythonJson} from './values.js';
import type {Principal} from '../../ports/bootstrap.js';
import type {ObjectValue,SynchronizationAccess,SynchronizationAccessRepository} from '../../ports/synchronization.js';
import {fail,pythonJson} from './values.js';
import {applicationConfigurations} from '../application-sk-runtime.js';
export class BusinessSynchronizationAccess implements SynchronizationAccess {
 constructor(private readonly repository:SynchronizationAccessRepository){}
 async owners(actor:Principal):Promise<ObjectValue[]>{if(!['superadmin','dealer'].includes(actor.role))fail('forbidden','设备不能调用管理接口。');return(await this.repository.owners(actor.role==='superadmin'?undefined:actor.id)).map(row=>({...row,config:parsePythonJson(row.config)}));}
 async requireApp(actor:Principal,sn:string,code:unknown,write:boolean){if(actor.role==='superadmin')return;if(write&&(actor.role as string)==='user')fail('forbidden','用户只能查看和使用自己的子应用。');if(!(await this.owners(actor)).some(row=>row.sn===sn&&row.code===code))fail('not_found','应用不存在或不属于当前账号。');}
 async recordApp(actor:Principal,sn:string,code:unknown){if(typeof code!=='string'||!code.startsWith('app_u_'))fail('upstream','创建结果缺少有效子应用 Code，需核实云端结果。');await this.repository.transaction(false,async rows=>{const existing=await rows.owner(sn,code);if(existing&&existing.creator_id!==actor.id)fail('conflict','应用已有其他归属，不能覆盖。');await rows.insertOwner(actor.id,sn,code);});}
 removeApp(sn:string,code:string){return this.repository.deleteOwner(sn,code);}
 async application(actor:Principal,id:unknown){const app=await this.repository.app(id);if(!app||actor.role!=='superadmin'&&app.dealer_id!==actor.id)fail('not_found','资源不存在或不属于当前代理商。');if(Number(app.deleted_at))fail('not_found','应用不存在或已删除。');const config=parsePythonJson(app.config) as ObjectValue,routes=await this.repository.routes(String(id)),voice=await this.repository.voiceRoutes(String(id));return {...app,version:Number(app.version),disabled:Number(app.disabled),config,routes,configurations:applicationConfigurations(String(id),config,routes,voice)};}
 async activeActor(actor:Principal){if(actor.role==='superadmin')return;const account=await this.repository.account(actor.id);if(!account||Number(account.disabled))fail('forbidden','账号已停用，未执行同步。');}
 async activeDealer(id:string){const plan=await this.repository.plan(id);if(!plan)fail('not_found','代理商不存在。');if(Number(plan.disabled)||Number(plan.expires_at)&&Number(plan.expires_at)<=Math.floor(Date.now()/1000))fail('forbidden','代理商权益已到期或被停用。');return(await this.repository.account(id)) as Principal;}
 recordRoute(id:string,sn:string,code:string,version:number){return this.repository.writeRoute(id,sn,code,version);}
 recordVoiceRoute(id:string,voice:string,sn:string,code:string,version:number){return this.repository.transaction(false,async rows=>{await rows.removeConflictingVoiceRoutes(id,voice,sn,code);await rows.writeVoiceRoute(id,voice,sn,code,version);});}
 publishRelease(app:ObjectValue,sns:string[]){return this.repository.transaction(true,async rows=>{
  const current=await rows.app(app.id);if(!current||Number(current.version)!==app.version||Number(current.disabled)||Number(current.deleted_at))fail('conflict','同步期间平台配置已更新，当前结果不能发布，请同步最新版本。');if(!sns.length)fail('conflict','没有可发布的 SN 路由。');
  for(const config of applicationConfigurations(app.id,app.config,await rows.routes(app.id),await rows.voiceRoutes(app.id))){const verified=new Set(config.upstream_routes.filter(r=>Number(r.synced_version)===app.version).map(r=>r.sn));if(sns.some(sn=>!verified.has(sn)))fail('conflict','部分 SN 或音色尚未核实，未发布应用。');}
  await rows.unpublishOtherSns(app.id,sns);await rows.writeRelease(app.id,app.version,pythonJson(app.config,false));
 });}
}
