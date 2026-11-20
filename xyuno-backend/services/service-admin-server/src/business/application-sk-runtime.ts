import {createHash} from 'node:crypto';
import type {ApplicationSkStore,Configuration,RuntimeRouteConfiguration} from '../ports/application-sk.js';
import type {DeviceSecrets} from '../ports/device-secrets.js';
import {applicationVoices} from './application-sk-validation.js';
import {ManagementFailure} from './errors.js';
export function applicationConfigurations(appId:string,config:Record<string,unknown>,routes:Record<string,unknown>[],voiceRoutes:Record<string,unknown>[],privateVoices:string[]=[]):Configuration[]{
 const publicVoices=applicationVoices(config),voices=[...new Set([...(publicVoices.length?publicVoices:['']),...privateVoices])];
 return voices.map(voice=>{let selected=voiceRoutes.filter(r=>r.voice_code===voice);if(!selected.length&&voice===(config.timbre_code??''))selected=routes.map(({app_id,...r})=>r);return {id:'cfg_'+createHash('sha256').update(appId+'\0'+voice).digest('hex').slice(0,24),voice,available:!!selected.length,upstream_routes:selected};});
}
const fail=(kind:ConstructorParameters<typeof ManagementFailure>[0],message:string):never=>{throw new ManagementFailure(kind,message);};
export async function resolveDevice(db:ApplicationSkStore,secrets:DeviceSecrets,now:number,key:unknown=null,keyId:unknown=null){
 const supplied=key!==null&&key!==undefined;
 if(supplied&&(typeof key!=='string'||!key.startsWith('sk-')||[...key].length<40||[...key].length>256))fail('unauthorized','业务接口需要设备 SK，管理口令不能用于对话。');
 const k=await db.resolveKey(supplied?secrets.digest(key as string):keyId,supplied);
 if(!k||k.revoked||k.expires_at<=now)return fail('unauthorized','设备 SK 无效、过期或已撤销。');
 const device=await db.device(k.device_id);
 if(!device)throw Error('Device key references missing device');
 const plan=await db.plan(device.dealer_id);
 if(!plan)return fail('not_found','代理商不存在。');
 if(plan.disabled||(plan.expires_at&&plan.expires_at<=now))fail('forbidden','代理商权益已到期或被停用。');
 const app=await db.app(device.app_id);
 if(!app)throw Error('Device references missing application');
 if(device.disabled||(device.expires_at&&device.expires_at<=now)||app.disabled||app.deleted_at)fail('forbidden','设备或应用已停用，或设备权益已到期。');
 if(supplied&&!await db.hasSecret(k.id))await db.storeSecret(k.id,secrets.encrypt(k.id,key as string));
 const pending=await db.pending(app.id),release=await db.release(app.id);
 const config:Record<string,unknown>=JSON.parse(release?.config??app.config),version=release?.version??0;
 const overrides=Object.fromEntries(Object.entries(JSON.parse(device.overrides)).filter(([,v])=>!!v));
 const privateVoices=await db.privateVoices(device.id,app.id,version,device.assignment_version);
 const allowed=[...new Set([...applicationVoices(config),...privateVoices])];
 if(!allowed.includes(overrides.timbre_code as string))delete overrides.timbre_code;
 const routes=(await db.routes(app.id,false)).map(({app_id,...r})=>r),voiceRoutes=await db.routes(app.id,true);
 const configurations=applicationConfigurations(app.id,config,routes,voiceRoutes,privateVoices).map(c=>{
  const upstream_routes=c.upstream_routes.filter(r=>version>0&&r.synced_version===version);return {...c,upstream_routes,available:!!upstream_routes.length};
 });
 const selected=overrides.timbre_code??config.timbre_code??'',scopes=['chat:text','chat:voice','history:read','history:write','context:use','profile:read','profile:write'];
 return {key_id:k.id,tenant:device.dealer_id,user:device.id,device_id:device.id,role:'device',legacy_device:!!device.legacy,
  expires_at:Math.min(...[k.expires_at,device.expires_at,plan.expires_at].filter(Boolean)),scopes:config.profile_enabled===false?scopes.filter(s=>!s.startsWith('profile:')):scopes,
  limits:{dealer_concurrency:plan.concurrency,device_concurrency:1,dealer_request_quota:0,device_request_quota:0},
  binding:{application_id:app.id,assignment_version:device.assignment_version,configuration_sync_pending:!!pending,model:'qwen3.7-plus',route_policy:'shared',upstream_routes:routes.filter(r=>version>0&&r.synced_version===version),config_version:version,...config,...overrides,voice_codes:allowed,default_configuration_id:configurations.find(c=>c.voice===selected)?.id??configurations[0]?.id??'',configurations}};
}
export function runtimeRoutes(principal:Awaited<ReturnType<typeof resolveDevice>>,configurationId:string,settings:RuntimeRouteConfiguration){
 const selected=principal.binding.configurations.find((c:Configuration)=>c.id===configurationId);
 if(!selected)return fail('forbidden','当前 SK 无权使用该配置。');
 const routes=selected.upstream_routes.flatMap((route:Record<string,unknown>)=>{
  const sn=String(route.sn),credential=settings.bySn[sn];
  if(!credential||typeof route.code!=='string'||!route.code.startsWith('app_u_'))return [];
  return [{app_id:settings.appId,sn,license_key:credential.license,app_code:route.code,device_code:settings.deviceCode,conversation_variable:settings.conversationVariable}];
 });
 if(!routes.length)return fail('unavailable','该配置尚无可用的上游子应用路由。');
 return {configuration_id:configurationId,voice:selected.voice,routes,input_audio:{encoding:settings.uploadFormat||'unknown',sample_rate:settings.uploadRate||0,channels:1},output_audio:{encoding:settings.downloadFormat||'unknown',sample_rate:settings.downloadRate||0,channels:1}};
}
