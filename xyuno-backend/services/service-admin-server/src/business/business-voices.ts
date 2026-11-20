import {createHash} from 'node:crypto';
import type {BusinessVoiceRepository,BusinessVoiceOptions,VoicePrincipal} from '../ports/business-voices.js';
import type {Principal} from '../ports/bootstrap.js';
import type {ObjectValue} from '../ports/synchronization.js';
import {ManagementFailure} from './errors.js';
import {applicationJson} from './application-sk-validation.js';
import {VoiceBindingsService} from './voice-bindings.js';
export const MAX_BUSINESS_AUDIO_BYTES=5*1024*1024;
export const businessVoiceFailure=(kind:ConstructorParameters<typeof ManagementFailure>[0],message:string):never=>{throw new ManagementFailure(kind,message);};
export const voiceConfigurationId=(app:string,voice:string)=>'cfg_'+createHash('sha256').update(app+'\0'+voice).digest('hex').slice(0,24);
export function sortedVoiceJson(value:unknown):string {if(value&&typeof value==='object'&&!Array.isArray(value)&&!(value instanceof Number))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+': '+sortedVoiceJson((value as ObjectValue)[key])).join(', ')+'}';if(Array.isArray(value))return '['+value.map(sortedVoiceJson).join(', ')+']';return applicationJson(value);}
export class BusinessVoicesService {
 readonly bindings:VoiceBindingsService;
 readonly now:()=>number;
 constructor(readonly repository:BusinessVoiceRepository,readonly options:BusinessVoiceOptions){this.now=options.now??(()=>Date.now()/1000);this.bindings=new VoiceBindingsService(this);}
 uuid(value:unknown):string{if(typeof value!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value))businessVoiceFailure('invalid','无效音色任务编号。');return value as string;}
 async job(p:VoicePrincipal,identity:unknown){const id=this.uuid(identity),row=await this.repository.read(db=>db.job(id));if(!row||row.tenant_id!==p.tenant||row.user_id!==p.user)return businessVoiceFailure('not_found','音色任务不存在或无权访问。');return row;}
 async speechGrants(p:VoicePrincipal){if(!this.options.lazyVoice)return [];return (await this.repository.read(db=>db.speechGrants(p))).map(r=>({id:voiceConfigurationId(p.binding.application_id,r.voice_code),voice:r.voice_code,label:r.name,available:true,speech_only:true}));}
 async presetGrants(){return Object.entries(await this.options.registry.availablePresets()).map(([voice,label])=>({id:'preset_'+createHash('sha256').update(voice).digest('hex').slice(0,24),voice,label,available:true,speech_only:true,preset:true}));}
 async voice(p:VoicePrincipal,identity:unknown):Promise<string>{
  for(const item of await this.presetGrants())if(item.id===identity)return item.voice;
  if(typeof identity==='string'&&identity.startsWith('preset_'))return businessVoiceFailure('not_found','预制音色不存在或已停用。');
  for(const item of await this.speechGrants(p))if(item.id===identity)return item.voice;
  for(const item of p.binding.configurations??[])if(item.id===identity){
   if(item.available===false)businessVoiceFailure('conflict','音色配置尚未就绪。');if(item.voice)return item.voice;
   const route=item.upstream_routes?.[0];if(!route)businessVoiceFailure('conflict','默认音色尚未同步。');
   const actual=(await this.options.cloud.app(route.sn,route.code)).data??{};
   if(actual.ai_app_code!==route.code||typeof actual.timbre_code!=='string'||!actual.timbre_code)businessVoiceFailure('conflict','无法确认授权应用的默认音色，请同步应用。');
   await this.options.cloud.putSnapshot('app',route.sn+':'+route.code,this.options.cloud.clean(actual));return actual.timbre_code;
  }
  const row=await this.job(p,identity);if(row.kind!=='registration')businessVoiceFailure('not_found','音色不存在。');
  const registered=await this.repository.read(db=>db.registration(row.remote_id));if(!registered||registered.state!=='completed')return businessVoiceFailure('conflict','音色尚未注册成功。');return registered.voice_code;
 }
 async configurations(p:VoicePrincipal){let result:ObjectValue[]=[];
  for(const item of p.binding.configurations??[]){let code=item.voice??'';
   if(!code){const inherited=new Set<string>();for(const route of item.upstream_routes??[]){const cached=await this.options.cloud.snapshot('app',route.sn+':'+route.code);if(cached?.data.timbre_code)inherited.add(cached.data.timbre_code);}if(inherited.size===1)code=[...inherited][0];}
   let label=item.voice?'':'应用默认音色';if(code&&p.tenant&&p.user){const registered=await this.repository.read(db=>db.registrationName(code,p.tenant,p.user));if(registered)label=registered;}
   result.push({id:item.id,voice:code,available:item.available??false,label});
  }
  for(const grant of await this.speechGrants(p)){result=result.filter(item=>item.id!==grant.id);result.push(grant);}result.push(...await this.presetGrants());return result;
 }
 async reserve(p:VoicePrincipal,request:ObjectValue,kind:string,code=''):Promise<{identity:string;old:ObjectValue|undefined}> {
  const identity=this.uuid(request.operation_id),fingerprint=createHash('sha256').update(sortedVoiceJson(request)).digest('hex');
  return this.repository.transaction(async db=>{const old=await db.job(identity);if(old){if(old.tenant_id!==p.tenant||old.user_id!==p.user||old.fingerprint!==fingerprint)businessVoiceFailure('conflict','音色操作编号已被使用。');return {identity,old};}await db.insertJob({id:identity,tenant_id:p.tenant,user_id:p.user,kind,voice_code:code,fingerprint,remote_id:identity});return {identity,old:undefined};},true);
 }
 async status(p:VoicePrincipal,actor:Principal,identity:unknown):Promise<ObjectValue>{const row=await this.job(p,identity);
  if(['binding','unbinding'].includes(row.kind))return this.bindings.status(row);
  if(row.state==='failed')return {id:identity,status:'failed',kind:row.kind,message:'音色操作未完成，请检查音频或配置。'};
  let result:ObjectValue;try{result=(row.kind==='registration'?await this.options.registry.view(actor,row.remote_id):row.kind==='deletion'?await this.options.registry.deletion(actor,row.remote_id):await this.options.preview.view(actor,row.remote_id)).job;}
  catch(error){if(!(error instanceof ManagementFailure)||error.kind!=='not_found')throw error;return {id:identity,status:'pending_reconcile',kind:row.kind,message:'提交结果待核实，不会自动重复调用上游。'};}
  return {id:identity,kind:row.kind,status:result.state,name:result.name??'',voice:result.voice_code??'',text:result.text??'',message:result.message??'',audio_available:['preview','tts'].includes(row.kind)&&result.state==='completed'&&(result.expires_at??0)>this.now()};
 }
 async handle(body:unknown):Promise<unknown>{
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='api_key,request'||!(body as ObjectValue).request||typeof (body as ObjectValue).request!=='object'||Array.isArray((body as ObjectValue).request))businessVoiceFailure('invalid','无效音色请求。');
  const b=body as ObjectValue,p=await this.options.access.resolve(b.api_key),r=b.request as ObjectValue,action=r.action;
  const scope=['list','status','audio','stream','binding_status'].includes(action)?'history:read':'history:write';
  if(!p.scopes.includes(scope)||(['preview','tts','prepare'].includes(action)&&!p.scopes.includes('chat:voice')))businessVoiceFailure('forbidden','当前 SK 无音色操作权限。');
  const actor:Principal={id:p.tenant,name:'',role:p.tenant==='root'?'superadmin':'dealer'};
  if(action==='list'){const registrations=[];for(const row of await this.repository.read(db=>db.registrations(p.tenant,p.user)))registrations.push({...row,...(row.voice_code?await this.bindings.view(p,row.id):{binding_status:'not_bound',configuration_id:null,available:false,has_binding:false})});return {registrations,configurations:await this.configurations(p),cloning_enabled:this.options.registry.cloningEnabled,registration_available:this.options.registry.cloningEnabled&&this.options.registry.uploadsAvailable,registration_reason:this.options.registry.cloningEnabled?'':'音色克隆已关闭，请选择已有音色。',models:[...this.options.registry.registrationModels],max_audio_bytes:MAX_BUSINESS_AUDIO_BYTES,max_browser_recording_seconds:120};}
  if(action==='prepare'){const code=await this.voice(p,r.voice_id);if(!this.options.snapshotVoice)return {status:'disabled'};try{await this.options.preview.prepareVoice(code);}catch(error){if(error instanceof ManagementFailure&&error.kind==='busy')return {status:'pending'};throw error;}return {status:'ready'};}
  if(action==='status')return this.status(p,actor,r.id);if(action==='binding_status')return this.bindings.view(p,r.voice_id);
  if(action==='binding'||action==='unbinding')return this.bindings.start(p,actor,r);
  if(['stream','cancel','audio'].includes(action)){const row=await this.job(p,r.id);if(!['preview','tts'].includes(row.kind))businessVoiceFailure('not_found','音频不存在。');if(action==='cancel')return this.options.preview.cancel(actor,row.remote_id);if(action==='stream')return this.options.preview.stream(actor,row.remote_id,Object.hasOwn(r,'offset')?r.offset:0);return {data:Buffer.from(await this.options.preview.audio(actor,row.remote_id)).toString('base64'),mime:'audio/wav'};}
  if(action==='registration'){
   this.options.registry.requireCloning();const encoded=r.data;
   if(typeof encoded!=='string'||encoded.length>Math.floor((MAX_BUSINESS_AUDIO_BYTES+2)/3)*4)businessVoiceFailure('too_large','音频不能超过 5MiB。');
   const match=/^([A-Za-z0-9+/]*)(=*)$/.exec(encoded),count=match?.[1]?.length??0,padding=match?.[2]?.length??0,remainder=count%4;
   if(!match||remainder===1||(remainder===2&&padding!==2)||(remainder===3&&padding!==1))businessVoiceFailure('invalid','无效录音数据。');
   let data:Uint8Array=Buffer.from(encoded,'base64');if(!data.length||data.length>MAX_BUSINESS_AUDIO_BYTES)businessVoiceFailure('too_large','音频不能超过 5MiB。');
   const {identity,old}=await this.reserve(p,r,'registration');if(old)return this.status(p,actor,identity);
   try{const recording=await this.options.recording(data,String(r.mime??''));data=recording.data;const result=await this.options.registry.createUploaded(actor,{operation_id:identity,name:r.name,model:Object.hasOwn(r,'model')?r.model:'cosyvoice-v3.5-plus',filename:'sample'+recording.suffix},data,p.tenant+':'+p.user);await this.repository.transaction(db=>db.updateJob(identity,{remote_id:result.job.id,state:'submitted'}));}
   catch(error){await this.repository.transaction(db=>db.updateJob(identity,{state:'failed'}));throw error;}return this.status(p,actor,identity);
  }
  if(!['preview','tts','deletion'].includes(action))businessVoiceFailure('invalid','未知音色操作。');
  const code=await this.voice(p,r.voice_id);
  if(action==='deletion'){const own=await this.job(p,r.voice_id);if(own.kind!=='registration')businessVoiceFailure('forbidden','只能删除自己注册的音色。');}
  if(action==='tts'&&(typeof r.text!=='string'||!r.text.trim()||r.text.length>2900))businessVoiceFailure('invalid','单次朗读文本需要1至2900字符。');
  const {identity,old}=await this.reserve(p,r,action,code);if(old)return this.status(p,actor,identity);
  try{if(action==='deletion')await this.options.registry.delete(actor,{operation_id:identity,voice_code:code,confirm:code});else await this.options.preview.create(actor,{operation_id:identity,voice_code:code},{principalOverride:p,billingPurpose:'user',previewText:action==='tts'?String(r.text):undefined});await this.repository.transaction(db=>db.updateJob(identity,{state:'submitted'}));}
  catch(error){await this.repository.transaction(db=>db.updateJob(identity,{state:'failed'}));throw error;}
  return this.status(p,actor,identity);
 }
 async close(){await this.bindings.close();}
}
