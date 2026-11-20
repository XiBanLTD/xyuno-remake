import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import pg from 'pg';
import {temporaryPostgres} from './helpers/postgres.js';import {bootstrapLegacyPlatform} from './helpers/legacy-platform.js';
import {ApplicationSkService} from '../src/business/application-sk.js';import {PgApplicationSkRepository} from '../src/data/application-sk-repository.js';import {AesDeviceSecrets} from '../src/infrastructure/device-secrets.js';
import {BusinessVoicesService} from '../src/business/business-voices.js';import {PgBusinessVoiceRepository} from '../src/data/business-voices-repository.js';import {VoicesService} from '../src/business/voices.js';import {PgVoicesRepository} from '../src/data/voices-repository.js';
import {ReentrantAdmissionLock} from '../src/infrastructure/admission-lock.js';import {businessRecording} from '../src/infrastructure/business-recording.js';import {NativeFileLock} from '../src/infrastructure/native-file-lock.js';
import type {BindingCloud,BusinessVoicePreview} from '../src/ports/business-voices.js';import type {ObjectValue,OperationRow} from '../src/ports/synchronization.js';import {ManagementFailure} from '../src/business/errors.js';
const root={id:'root',role:'superadmin',name:'root'} as const;
export async function fixture(t:{after:(fn:()=>Promise<void>)=>void},lazy=true){
 const temp=temporaryPostgres(),pool=new pg.Pool(temp.config),directory=mkdtempSync(join(tmpdir(),'xyuno-business-voice-'));let service:BusinessVoicesService|undefined,registry:VoicesService|undefined;
 t.after(async()=>{await service?.close();await registry?.close();await pool.end();temp.close();rmSync(directory,{recursive:true,force:true});});
 const old=await bootstrapLegacyPlatform(pool,directory,temp.config),access=new ApplicationSkService(new PgApplicationSkRepository(pool),new AesDeviceSecrets(old.secret));
 const app=await access.mutate(root,{action:'create_application',name:'voice-app'}),appId=String(app.app_id);
 await pool.query("INSERT INTO platform.application_releases VALUES($1,1,'{}')",[appId]);
 const device=await access.mutate(root,{action:'create_device',app_id:appId,name:'voice-user'}),other=await access.mutate(root,{action:'create_device',app_id:appId,name:'other'});
 const repo=new PgBusinessVoiceRepository(pool);await repo.migrate();
 const registryCalls:string[]=[];registry=new VoicesService(new PgVoicesRepository(pool),{systemCodes:[],presets:{'cosyvoice-v2-public':'公共音色'},uploads:{urlTtl:3600,objectKey:id=>'test/'+id+'.wav',putAndSign:async()=> 'https://audio.invalid/test.wav',delete:async()=>{}},audio:{validate:async()=>'.wav'},upstreamReferences:{inspect:async()=>({routes:[],snapshots:[],operations:[]})},manager:{post:async(path)=>{registryCalls.push(path);return {data:path.endsWith('/delete')?true:'cosyvoice-v2-fixture',request_id:'controlled-upstream'};}}});
 const admission=new ReentrantAdmissionLock(),journal=new Map<string,OperationRow>(),children=new Map<string,ObjectValue>(),cloudCalls:ObjectValue[]=[];
 let active:{id:string;actor_id:string;target:string}|null=null,uncertain=false,replyGate:Promise<void>|undefined;
 const cloud:BindingCloud={
  withAdmission:fn=>admission.run(fn),active:()=>active!==null,reserveExternal:holder=>{if(active)throw Error('double admission');active=holder;},releaseExternal:id=>{if(active?.id===id)active=null;},
  lockSn:async(sn,fn)=>{const lock=NativeFileLock.tryAcquire(join(directory,sn+'.lock'));if(!lock)throw new ManagementFailure('conflict','目标License正在对话，请空闲后重试绑定或解绑。');try{return await fn();}finally{lock.release();}},
  checkSn:sn=>{if(sn!=='fixture-sn')throw new ManagementFailure('not_found','该 SN 不在当前 keys 的管理范围内。');},
  app:async(_sn,code)=>({data:children.get(code)??{ai_app_code:code,llm_variable:{}}}),
  listApps:async()=>({data:[...children.values()]}),provisionSns:async()=>['fixture-sn'],applicationFields:()=>({llm_variable:{role:'fixture'}}),
  mutate:async(body,actor,sn)=>{cloudCalls.push(body);if(replyGate)await replyGate;const code=body.action==='create'?'app_u_private':body.app_code;if(body.action!=='delete')children.set(code,{ai_app_code:code,...body.fields});else children.delete(code);const result={data:{ai_app_code:code}};journal.set(body.operation_id,{id:body.operation_id,fingerprint:'fixture',action:body.action,sn,app_code:body.app_code??'',actor_id:actor.id,status:uncertain?'uncertain':'completed',result:JSON.stringify(result),created_at:''});return {status:uncertain?'uncertain':'completed',result};},
  operation:async id=>journal.get(id)??null,finishOperation:async(id,status,result)=>{Object.assign(journal.get(id)!,{status,result:JSON.stringify(result)});},
  recordApp:async()=>{},removeApp:async()=>{},recordVoiceRoute:async(app,voice,sn,code,version)=>{await pool.query('INSERT INTO platform.application_voice_routes VALUES($1,$2,$3,$4,$5) ON CONFLICT(app_id,voice_code,sn) DO UPDATE SET code=excluded.code,synced_version=excluded.synced_version',[app,voice,sn,code,version]);},
  snapshot:async()=>null,putSnapshot:async()=>{},forgetApp:async()=>{},clean:v=>v,appCode:'app_t_base',
 };
 const previews=new Map<string,ObjectValue>(),previewCalls:ObjectValue[]=[];
 const preview:BusinessVoicePreview={prepareVoice:async()=>{},view:async(_actor,id)=>{const job=previews.get(id);if(!job)throw new ManagementFailure('not_found','missing');return {job};},cancel:async(_actor,id)=>({id,status:'cancelled'}),stream:async(_actor,id,offset)=>({id,offset}),audio:async()=>Buffer.from('RIFF-fixture'),create:async(_actor,body,options)=>{previewCalls.push(options);previews.set(body.operation_id,{id:body.operation_id,state:'completed',text:options.previewText??'',voice_code:body.voice_code,expires_at:Date.now()/1000+100});return {};}};
 service=new BusinessVoicesService(repo,{access,registry,preview,cloud,recording:businessRecording,lazyVoice:lazy,snapshotVoice:false});
 const oracle=(request:ObjectValue,apiKey=device.issued_sk,operation?:string,kind?:string)=>JSON.parse(execFileSync(old.python,['-B',fileURLToPath(new URL('./helpers/business-voices-oracle.py',import.meta.url)),old.source,old.path,old.dsn],{encoding:'utf8',input:JSON.stringify({api_key:apiKey,request,lazy,operation,kind}),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}));
 const call=(request:ObjectValue,key=device.issued_sk)=>service!.handle({api_key:key,request}) as Promise<ObjectValue>;
 const register=async()=>{const request={action:'registration',operation_id:randomUUID(),name:'用户私有声音',model:'cosyvoice-v2',mime:'audio/wav',data:Buffer.from('controlled-audio').toString('base64')};await call(request);await registry!.idle();return request;};
 return {old,pool,repo,service,registry,access,appId,device,other,oracle,call,register,registryCalls,cloudCalls,journal,children,previewCalls,cloud,directory,setUncertain:(value:boolean)=>{uncertain=value;},gate:(value:Promise<void>|undefined)=>{replyGate=value;}};
}
