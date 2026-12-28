import { createHash } from 'node:crypto';
import type { Principal } from '../ports/bootstrap.js';
import type { VoiceRow, VoiceSession, VoicesRepository, VoicesOptions } from '../ports/voices.js';
import { ManagementFailure } from './errors.js';
import { fail, object, pythonJson, UpstreamManagementError } from './synchronization/values.js';

export const REGISTRATION_MODELS=['cosyvoice-v1','cosyvoice-v2','cosyvoice-v3-flash','cosyvoice-v3-plus','cosyvoice-v3.5-plus'];
export const voiceModel=(code:unknown)=>typeof code==='string'?REGISTRATION_MODELS.find(model=>code.startsWith(model+'-'))??null:null;
const consoleActor=(actor:Principal)=>{if(!['superadmin','dealer'].includes(actor.role))fail('forbidden','设备不能调用管理接口。');};
const exact=(body:unknown,keys:string[])=>object(body)&&Object.keys(body).length===keys.length&&keys.every(k=>k in body);
const uuid=(value:unknown)=>{if(typeof value!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))fail('invalid','操作编号无效。');return value;};
const trim=(value:string)=>value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu,'');
const name=(value:unknown)=>{if(typeof value!=='string'||Array.from(trim(value)).length<1||Array.from(trim(value)).length>80)fail('invalid','名称应为 1～80 个字符。');return trim(value);};
const pick=(row:VoiceRow,keys:string[])=>Object.fromEntries(keys.map(key=>[key,row[key]]));
export function containsVoiceCode(value:unknown,code:string):boolean {
 if(typeof value==='string'){if(value===code)return true;try{const decoded=JSON.parse(value);return decoded!==value&&containsVoiceCode(decoded,code);}catch{return false;}}
 return Array.isArray(value)?value.some(v=>containsVoiceCode(v,code)):object(value)?Object.values(value).some(v=>containsVoiceCode(v,code)):false;
}
export function parseVoicePresets(rows:unknown):Record<string,string>{
 if(!Array.isArray(rows)||rows.length>100)throw Error('预制音色目录必须是最多 100 项的列表。');
 const presets:Record<string,string>={};for(const row of rows){if(!exact(row,['code','name'])||typeof row.code!=='string'||!voiceModel(row.code)||Array.from(row.code).length>256||/[\s\u001c-\u001f\u0085\x00-\x1f]/u.test(row.code)||typeof row.name!=='string'||!trim(row.name)||Array.from(trim(row.name)).length>80||row.code in presets)throw Error('预制音色需要唯一有效的 Code 和名称。');presets[row.code]=trim(row.name);}return presets;
}
// 列表只返回最近 50 条删除记录；多取 1 条判断是否被截断（PG14）。
const deletionLimit=50;
export class VoicesService {
 readonly cloningEnabled:boolean; readonly presets:Record<string,string>;
 readonly registrationModels=REGISTRATION_MODELS;
 private tasks=new Set<Promise<void>>();private cleanupTail:Promise<void>=Promise.resolve();private timer?:ReturnType<typeof setTimeout>;private cleanupStarted=false;
 private readonly now:()=>number;
 constructor(private readonly repository:VoicesRepository,private readonly options:VoicesOptions){this.cloningEnabled=options.cloningEnabled??true;this.presets=options.presets??{};this.now=options.now??(()=>Date.now()/1000);}
 async recover(){await this.repository.transaction(s=>s.recover(),false);}
 startCleanup(){if(this.options.uploads&&!this.cleanupStarted){this.cleanupStarted=true;const tick=async()=>{await this.cleanupDue().catch(()=>{});if(this.cleanupStarted)this.timer=setTimeout(()=>{void tick();},60000);};void tick();}}
 async close(){this.cleanupStarted=false;clearTimeout(this.timer);this.timer=undefined;await this.idle();await this.cleanupTail;}
 async idle(){while(this.tasks.size)await Promise.all([...this.tasks]);}
 private schedule(run:()=>Promise<void>){const task=Promise.resolve().then(run).catch(()=>{}).finally(()=>this.tasks.delete(task));this.tasks.add(task);}
 get uploadsAvailable(){return Boolean(this.options.uploads);}
 requireCloning(){if(!this.cloningEnabled)fail('forbidden','音色克隆已关闭，请选择已有音色。');}
 async availablePresets(){return this.repository.read(async s=>{const blocked=await s.blockedPresets(Object.keys(this.presets));return Object.fromEntries(Object.entries(this.presets).filter(([code])=>!blocked.includes(code)));});}
 private async public(session:VoiceSession,row:VoiceRow):Promise<VoiceRow>{return {...pick(row,['id','creator_id','name','model','voice_code','state','request_id','message','created_at']),audio_cleanup:(await session.upload(row.id))?.cleanup_state??null};}
 private publicDeletion(row:VoiceRow){return pick(row,['id','voice_code','state','request_id','message','created_at']);}
 async view(actor:Principal,id?:string){consoleActor(actor);return this.repository.read(async s=>{
  if(id){const row=await s.registration(id);if(!row||(actor.role!=='superadmin'&&row.creator_id!==actor.id))fail('not_found','音色注册记录不存在。');return {job:await this.public(s,row)};}
  const rows=await s.registrations(actor),catalogRows=await s.catalog(actor),catalog=new Map<string,VoiceRow>();
  for(const code of this.options.systemCodes)catalog.set(code,{code,name:code,shared:true,creator_id:'root'});
  for(const r of catalogRows)catalog.set(r.voice_code,{code:r.voice_code,name:r.name,model:r.model,shared:r.creator_id==='root',creator_id:r.creator_id});
  const blocked=await s.blockedPresets(Object.keys(this.presets));for(const [code,label] of Object.entries(this.presets))if(!blocked.includes(code))catalog.set(code,{code,name:label,model:voiceModel(code),shared:true,creator_id:'root',preset:true});
  const registered=new Set(catalogRows.map(r=>r.voice_code));for(const [code,v] of catalog){v.can_delete=registered.has(code)&&!this.options.systemCodes.includes(code)&&!(code in this.presets)&&(actor.role==='superadmin'||v.creator_id===actor.id);v.delete_reason=v.can_delete?'':code in this.presets?'预制音色须先从公共目录移除。':this.options.systemCodes.includes(code)?'配置导入的音色不通过此处删除。':'只能删除自己注册的音色。';}
  const jobs=[];for(const row of rows)jobs.push(await this.public(s,row));const deletions=await s.deletions(actor,deletionLimit+1);return {voices:[...catalog.values()],jobs,cloning_enabled:this.cloningEnabled,upload_enabled:this.cloningEnabled&&Boolean(this.options.uploads),deletions:deletions.slice(0,deletionLimit).map(r=>this.publicDeletion(r)),deletions_has_more:deletions.length>deletionLimit};
 });}
 async deletion(actor:Principal,id:string){consoleActor(actor);return this.repository.read(async s=>{const row=await s.deletion(id);if(!row||(actor.role!=='superadmin'&&row.creator_id!==actor.id))fail('not_found','音色删除记录不存在。');return {job:this.publicDeletion(row)};});}
 async create(actor:Principal,input:unknown){consoleActor(actor);this.requireCloning();if(!exact(input,['operation_id','name','model','audio_file_url']))fail('invalid','需要操作编号、音色名称、模型和公网音频 URL。');const body=input as VoiceRow,url=body.audio_file_url;
  if(typeof url!=='string'||Array.from(url).length>4096||/[\s\u001c-\u001f\u0085]/u.test(url))fail('invalid','音频 URL 无效。');
  let parsed:URL;try{parsed=new URL(url);}catch{fail('invalid','音频需要公网可访问的 HTTP(S) 地址。');}
  if(!['https:','http:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password||parsed.hash)fail('invalid','音频需要公网可访问的 HTTP(S) 地址。');
  return this.createPrepared(actor,body,url);
 }
 async createUploaded(actor:Principal,input:unknown,data:Uint8Array,ownerScope?:unknown){consoleActor(actor);this.requireCloning();if(!this.options.uploads)fail('unavailable','尚未配置 OSS 凭据，暂不能上传音频；仍可使用公网音频 URL。');if(!exact(input,['operation_id','name','model','filename']))fail('invalid','需要操作编号、音色名称、模型和文件名。');const metadata=input as VoiceRow;if(!this.options.audio)throw Error('Audio validator must be configured with uploads');const suffix=await this.options.audio.validate(data,metadata.filename);const body:VoiceRow={...pick(metadata,['operation_id','name','model']),audio_sha256:createHash('sha256').update(data).digest('hex')};if(ownerScope!==undefined&&ownerScope!==null)body._owner_scope=ownerScope;return this.createPrepared(actor,body,undefined,data,suffix);}
 private async createPrepared(actor:Principal,body:VoiceRow,url?:string,data?:Uint8Array,suffix?:string){const id=uuid(body.operation_id),label=name(body.name);if(!REGISTRATION_MODELS.includes(body.model))fail('invalid','请选择支持的合成模型：'+REGISTRATION_MODELS.join('、')+'。');const {operation_id:_,...fields}=body;const fingerprint=createHash('sha256').update(pythonJson({...fields,creator_id:actor.id},true,true)).digest('hex');
  const previous=await this.repository.transaction(async s=>{
   const row=await s.registration(id);if(row){if(row.creator_id!==actor.id||row.fingerprint!==fingerprint)fail('conflict','操作编号已用于其他请求。');return {job:await this.public(s,row)};}
   const existing=await s.previous(fingerprint);if(existing){if(existing.state==='uncertain')fail('conflict','同一音色注册结果待核实，不能重复提交。');return {job:await this.public(s,existing)};}
   if(await s.runningCount()>=4)fail('conflict','已有音色注册正在进行，请稍后提交。');await s.insertRegistration({id,creator_id:actor.id,name:label,model:body.model,fingerprint});if(data!==undefined)await s.insertUpload(id,this.options.uploads!.objectKey(id,suffix!),this.now()+86400);return null;
  });if(previous)return previous;this.schedule(()=>this.run(id,url,body.model,data));return this.view(actor,id);
 }
 async run(id:string,url:string|undefined,model:string,data?:Uint8Array){let state='uncertain',code:string|null=null,requestId:string|null=null,message='音色注册结果待核实，请到上游确认，勿重复注册。';
  if(data!==undefined){try{const upload=await this.repository.read(s=>s.upload(id));url=await this.options.uploads!.putAndSign(upload!.object_key,data);await this.repository.read(s=>s.updateUpload(id,{cleanup_after:this.now()+this.options.uploads!.urlTtl+300}));}catch{await this.repository.transaction(async s=>{await s.updateRegistration(id,{state:'failed',message:'音频上传 OSS 失败，尚未提交音色注册。请检查存储配置与授权。'});await s.updateUpload(id,{cleanup_after:this.now()+300});},false);return;}}
  try{const reply=await this.options.manager.post('/agent/voice/create',{audio_file_url:url,model},true);requestId=reply.request_id??null;const value=reply.data;if(typeof value==='string'&&value&&Array.from(value).length<=256&&!value.includes('\0')){code=value;state='completed';message='音色注册成功，可加入 APP 可选音色。';}}
  catch(error){if(error instanceof UpstreamManagementError){requestId=error.requestId;if(!error.uncertainWrite){state='failed';message='上游拒绝注册，请检查音频格式、模型和租户音色配额。';const reason=error.message.trim().toLowerCase();if(reason==='valid audio too short!')message='有效语音过短，请录制 10～20 秒，并包含超过 5 秒的连续讲话；请勿用静音填充时长。';else if(reason==='silent audio error!')message='录音中未检测到有效语音，请检查麦克风并重新录制 10～20 秒清晰讲话。';}}}
  await this.repository.transaction(async s=>{try{await s.updateRegistration(id,{state,voice_code:code,request_id:requestId,message});}catch{await s.updateRegistration(id,{state:'uncertain',message:'音色已提交但本地登记失败，请核实，勿重复注册。'});}if(state==='completed'||state==='failed')await s.updateUpload(id,{cleanup_after:this.now()});},false);await this.cleanupDue(id);
 }
 async cleanupDue(id?:string){if(!this.options.uploads)return;const run=this.cleanupTail.then(async()=>{const rows=await this.repository.read(s=>s.cleanupDue(this.now(),id));for(const row of rows){try{await this.options.uploads!.delete(row.object_key);}catch{await this.repository.read(s=>s.updateUpload(row.job_id,{cleanup_state:'retrying',attempts:Number(row.attempts)+1,cleanup_after:this.now()+Math.min(3600,60*2**Math.min(Number(row.attempts),6))}));continue;}await this.repository.read(s=>s.updateUpload(row.job_id,{cleanup_state:'deleted'}));}});this.cleanupTail=run.catch(()=>{});return run;}
 private async requireUnreferenced(s:VoiceSession,code:string){if(code in this.presets)fail('conflict','音色仍在预制音色公共目录中，请先移除。');const refs=await s.references(code);
  for(const raw of refs.apps){const c=JSON.parse(raw);if(c.timbre_code===code||(c.voice_codes??[]).includes(code))fail('conflict','音色仍在 APP 默认音色或可选音色中，请先移除并同步上游。');}
  if(refs.devices.some(raw=>JSON.parse(raw).timbre_code===code))fail('conflict','音色仍被设备默认设置引用，请先更换。');
  if(refs.owners.some(raw=>JSON.parse(raw).timbre_code===code))fail('conflict','音色仍被已登记的子应用引用，请先更换并同步。');
  if(refs.bindings)fail('conflict','音色仍有设备专属绑定，请先解除绑定并完成子应用清理。');if(refs.routes)fail('conflict','音色仍有已同步的配置子应用引用，请先从 APP 移除并完成上游清理。');if(refs.previews)fail('conflict','该音色正在试听，请等待试听完成。');
  if(refs.drafts.some(raw=>JSON.parse(raw).timbre_code===code))fail('conflict','音色仍在应用配置草稿中，请先更换并同步。');if(refs.sync.some(raw=>containsVoiceCode(raw,code)))fail('conflict','应用同步正在进行或待核实，请完成后再删除音色。');
  const upstream=await this.options.upstreamReferences.inspect(),detach=Boolean(this.options.prepareDelete);if(!detach&&upstream.routes.some(r=>r.voice_code===code))fail('conflict','试听子应用仍绑定此音色，请先试听另一个音色释放引用。');if(upstream.routes.some(r=>r.code===null&&r.state==='uncertain'))fail('conflict','存在创建结果待核实的试听子应用，请先核实其音色引用。');
  const previews=new Set(detach?upstream.routes.filter(r=>r.code!==null).map(r=>r.code):[]);if(upstream.snapshots.some(raw=>{const app=JSON.parse(raw);return app.timbre_code===code&&!previews.has(app.ai_app_code);}))fail('conflict','上游应用快照仍引用此音色，请更换后同步最新状态。');if(upstream.operations.some(r=>containsVoiceCode(r.app_code,code)||containsVoiceCode(r.result,code)))fail('conflict','有上游管理操作正在执行或待核实，请完成后再删除音色。');
 }
 async delete(actor:Principal,input:unknown){consoleActor(actor);if(!exact(input,['operation_id','voice_code','confirm']))fail('invalid','删除需要操作编号、音色 Code 和确认内容。');const body=input as VoiceRow,id=uuid(body.operation_id),code=body.voice_code;if(typeof code!=='string'||!code||Array.from(code).length>256||body.confirm!==code)fail('invalid','确认内容与要删除的音色 Code 不一致。');
  const result=await this.repository.transaction(async s=>{const previous=await s.deletion(id);if(previous){if(previous.creator_id!==actor.id||previous.voice_code!==code)fail('conflict','操作编号已用于其他请求。');return {previous:{job:this.publicDeletion(previous)},registration:null};}const row=await s.registrationByCode(code);if(!row||this.options.systemCodes.includes(code)||code in this.presets||(actor.role!=='superadmin'&&row.creator_id!==actor.id))fail('forbidden','只能删除有权限的本平台注册音色；配置导入的音色不支持在此删除。');if(row.state!=='completed')fail('conflict','音色正在删除、已删除或结果待核实，请查看删除记录。');await this.requireUnreferenced(s,code);await s.insertDeletion({id,creator_id:actor.id,registration_id:row.id,voice_code:code});await s.updateRegistration(row.id,{state:'deleting',message:'音色正在删除，暂不可使用。'});return {previous:null,registration:row.id};});
  if(result.previous)return result.previous;this.schedule(()=>this.runDelete(id,result.registration!,code));return this.deletion(actor,id);
 }
 async runDelete(id:string,registration:string,code:string){let state='uncertain',registrationState='delete_uncertain',message='删除结果待核实，勿重复删除或重新绑定。',requestId:string|null=null,submitted=false;
  try{await this.options.prepareDelete?.(code);submitted=true;const reply=await this.options.manager.post('/agent/voice/delete',{voice_code:code},true);requestId=reply.request_id??null;if(reply.data===true){state='completed';registrationState='deleted';message='音色已从上游删除，无法恢复。';}}
  catch(error){if(error instanceof UpstreamManagementError){requestId=error.requestId;if(!submitted){state='failed';registrationState='completed';message='试听子应用解绑未完成，尚未删除音色。请稍后重试。';}else if(!error.uncertainWrite){state='failed';registrationState='completed';message='上游拒绝删除，音色已保留。请检查上游引用和权限。';}}else if(!submitted){state='failed';registrationState='completed';message=error instanceof ManagementFailure?error.message:'删除前的引用清理失败，音色已保留。';}}
  await this.repository.transaction(async s=>{await s.updateDeletion(id,{state,request_id:requestId,message});await s.updateRegistration(registration,{state:registrationState,message});},false);
 }
}
