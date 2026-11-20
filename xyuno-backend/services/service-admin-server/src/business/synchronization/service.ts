import {randomBytes,randomUUID} from 'node:crypto';
import type {Principal} from '../../ports/bootstrap.js';
import type {AdmissionLock,ObjectValue,SyncStore} from '../../ports/synchronization.js';
import {ManagementFailure} from '../errors.js';
import {appFields,fail,object,pythonJson,pythonEqual} from './values.js';
import {SynchronizationResources} from './resources.js';
import type {OperationsService} from './operations.js';
export class SynchronizationService {
 private current:{id:string;actor_id:string;target:string}|null=null;
 private jobs=new Set<Promise<void>>();
 constructor(readonly resources:SynchronizationResources,private readonly store:SyncStore,private readonly admission:AdmissionLock,readonly operations:OperationsService){}
 active(){return this.current!==null;}
 reserveExternal(holder:{id:string;actor_id:string;target:string}){if(this.current)fail('conflict','已有云端同步正在进行，本地浏览和保存仍可使用。');this.current=holder;}
 releaseExternal(id:string){if(this.current?.id===id)this.current=null;}
 withAdmission<T>(action:()=>Promise<T>){return this.admission.run(action);}
 async close(){await Promise.all(this.jobs);}
 async recover(){await this.resources.journal.recover();await this.store.recover();}
 async saveDraft(input:unknown,actor:Principal){
  if(!object(input)||Object.keys(input).sort().join(',')!=='app_code,fields,revision,sn')fail('invalid','草稿参数不正确。');
  const sn=this.resources.sn(input.sn),code=input.app_code;await this.resources.access.requireApp(actor,sn,code,true);
  if(typeof code!=='string'||!code.startsWith('app_u_')||!(typeof input.revision==='bigint'||Number.isInteger(input.revision))||input.revision<0)fail('invalid','仅支持保存子应用配置，请检查版本号。');
  const draft=await this.store.saveDraft(sn,code,this.resources.clean(appFields(input)),actor.id,input.revision);return {draft,message:'已保存到数据库，尚未同步上游。'};
 }
 async status(actor:Principal,id?:string){return {job:await this.store.job(actor,id)};}
 async start(input:unknown,actor:Principal):Promise<ObjectValue>{
  if(!object(input)||Object.keys(input).some(k=>!['action','sn','app_code','revision','app_id'].includes(k))||!['pull','push','provision'].includes(input.action))fail('invalid','同步参数不正确。');
  const body={...input},action=body.action;let sn=body.sn,code=body.app_code;
  if(action==='provision'){if(Object.keys(body).sort().join(',')!=='action,app_id')fail('invalid','应用同步由平台选择上游资源。');await this.resources.access.application(actor,body.app_id);}
  if(sn||code||action==='push'){sn=this.resources.sn(sn);if(typeof code!=='string'||!/^app_[tu]_/.test(code))fail('invalid','请输入有效的应用 Code。');await this.resources.access.requireApp(actor,sn,code,action==='push');}
  const target=pythonJson(body,true,true);
  return this.withAdmission(async()=>{
   if(this.current){if(this.current.actor_id===actor.id&&this.current.target===target)return this.status(actor,this.current.id);fail('conflict','已有云端同步正在进行，本地浏览和保存仍可使用。');}
   if(action==='provision'&&await this.store.uncertain(target))fail('conflict','此应用之前的上游同步结果待核实，不能重复创建。');
   if(action==='push'){if(!(typeof body.revision==='bigint'||Number.isInteger(body.revision)))fail('invalid','同步需要指定草稿版本。');await this.store.claim(sn,code,body.revision);}
   const id=randomBytes(16).toString('hex');await this.store.createJob(id,actor.id,target);this.current={id,actor_id:actor.id,target};
   // Schedule outside the admission AsyncLocalStorage scope; the worker must reacquire
   // admission when finishing rather than inheriting the caller's reentrant lock.
   const job=this.admission.background(()=>new Promise<void>(resolve=>setTimeout(resolve,0)).then(()=>this.run(id,body,{...actor})));this.jobs.add(job);job.finally(()=>this.jobs.delete(job)).catch(()=>{});
   return this.status(actor,id);
  });
 }
 applicationFields(app:ObjectValue,current:ObjectValue){const config=app.config,variable=this.resources.config.customVariable;if(!variable)fail('invalid','请先在 keys 中配置应用自定义变量名称；不能用对话变量代替。');if(variable in(config.llm_variable||{}))fail('invalid','提示词变量请通过应用提示词填写，不要在其他自定义变量中重复配置。');if(!object(current.llm_variable??{}))fail('upstream','上游自定义变量格式异常，未覆盖现有配置。');const fields:ObjectValue=Object.fromEntries(['prologue','enable_search'].filter(k=>k in config).map(k=>[k,config[k]]));fields.llm_variable={...(current.llm_variable??{}),...(config.llm_variable??{}),[variable]:config.instructions??''};if(config.timbre_code)fields.timbre_code=config.timbre_code;return appFields({fields},true);}
 private async run(id:string,body:ObjectValue,actor:Principal){
  let state='completed',message='已从上游同步到数据库。',operationId:string|undefined,sn=body.sn,code=body.app_code;const r=this.resources;
  try{await r.access.activeActor(actor);
   if(body.action==='provision'){
    const app=await r.access.application(actor,body.app_id),dealer=await r.access.activeDealer(app.dealer_id);if(app.disabled)fail('conflict','应用已停用，未同步上游。');const targetSns=await r.provisionSns();let synchronized=0;
    for(const configuration of app.configurations){const voice=configuration.voice,routes=new Map(configuration.upstream_routes.map((route:ObjectValue)=>[route.sn,route]));for(const targetSn of targetSns){const route=routes.get(targetSn) as ObjectValue|undefined;let fields:ObjectValue,reply:ObjectValue;
     if(route){sn=route.sn;code=route.code;fields=this.applicationFields(app,(await r.app(sn,code)).data);fields.name=app.name;if(voice)fields.timbre_code=voice;else if(!app.config.timbre_code)fields.timbre_code=(await r.app(sn,r.config.appCode)).data.timbre_code;reply=await this.operations.mutate({operation_id:randomUUID(),action:'update',sn,app_code:code,fields},dealer);}
     else{const parent=(await r.app(targetSn,r.config.appCode)).data;fields=this.applicationFields(app,parent);if(voice)fields.timbre_code=voice;else if(!app.config.timbre_code){if(typeof parent.timbre_code!=='string'||!parent.timbre_code)fail('upstream','无法确认父应用默认音色，未创建配置子应用。');fields.timbre_code=parent.timbre_code;}
      const creation:ObjectValue={operation_id:randomUUID(),action:'create',fields};if(dealer.role==='superadmin')Object.assign(creation,{sn:targetSn,app_code:r.config.appCode});reply=await this.operations.mutate(creation,dealer,targetSn);operationId=reply.operation_id;
      if(reply.status!=='completed'){state=reply.status;message=reply.result?.message||'配置子应用创建失败。';fail('upstream',message);}
      code=reply.result.data.ai_app_code;sn=(await r.journal.operation(reply.operation_id))!.sn;state='uncertain';message='上游已创建配置子应用，平台映射待核实，禁止重复创建。';await r.access.recordVoiceRoute(app.id,voice,sn,code,0);if(voice===(app.config.timbre_code??''))await r.access.recordRoute(app.id,sn,code,0);
      reply=await this.operations.mutate({operation_id:randomUUID(),action:'update',sn,app_code:code,fields:{name:app.name}},dealer);fields.name=app.name;
     }
     operationId=reply.operation_id;state=reply.status;message=reply.result?.message||'同步未完成';if(state!=='completed')fail('upstream',message);
     state='uncertain';message='上游配置已提交，等待回读核实，禁止重复创建。';const actual=(await r.app(sn,code)).data;if(!Object.keys(fields).every(k=>pythonEqual(actual[k],fields[k])))fail('upstream','上游配置回读不一致，保留待核实状态。');
     await r.access.recordVoiceRoute(app.id,voice,sn,code,app.version);if(voice===(app.config.timbre_code??''))await r.access.recordRoute(app.id,sn,code,app.version);synchronized++;state='completed';message='该路由已回读核实。';await this.store.progress(id,`已核实 ${synchronized}/${targetSns.length*app.configurations.length} 个配置子应用。`);
    }}
    await r.access.publishRelease(app,targetSns);state='completed';message=`已同步并核实 ${targetSns.length} 个共享 SN、${synchronized} 个配置子应用；任务自动选择空闲 SN。`;
   }else if(body.action==='push'){
    const draft=(await this.store.draft(sn,code))!;const reply=await this.operations.mutate({operation_id:randomUUID(),action:'update',sn,app_code:code,fields:draft.fields},actor);operationId=reply.operation_id;state=reply.status;message=reply.result?.message||'同步未完成';if(state==='completed'){state='uncertain';message='上游已接受配置，回读结果待核实，请勿重复提交。';const actual=(await r.app(sn,code)).data;if(Object.keys(draft.fields).every(k=>pythonEqual(actual[k],draft.fields[k]))){state='completed';message='已同步上游并回读核实，配置在下一次上游对话生效。';}}
   }else if(sn)await r.app(sn,code);
   else if(actor.role==='superadmin'){await r.licenses();if(!(await r.catalog()).complete){state='partial';message='部分应用查询未完成，保留已有数据，可稍后再次拉取。';}}
   else{const records=await r.access.owners(actor);await r.licenses([...new Set<string>(records.map(row=>row.sn))].sort());for(const row of records)await r.app(row.sn,row.code);}
  }catch(error){if(state!=='uncertain')state='failed';if(state!=='uncertain')message='同步未完成，保留数据库数据与本地草稿。'+(error instanceof ManagementFailure?error.message:'请稍后重试拉取或检查上游状态。');}
  finally{if(body.action==='push')await this.store.finishDraft(sn,code,body.revision,state==='completed'?'synced':state,message);if(state==='uncertain'&&operationId)await r.journal.markUncertain(operationId);await this.withAdmission(async()=>{await this.store.finishJob(id,state,message);this.current=null;});}
 }
}
