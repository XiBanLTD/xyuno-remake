import {randomUUID} from 'node:crypto';
import type {BusinessVoicesService} from './business-voices.js';
import {businessVoiceFailure as fail,voiceConfigurationId,sortedVoiceJson} from './business-voices.js';
import {ManagementFailure} from './errors.js';
import type {VoicePrincipal} from '../ports/business-voices.js';
import type {Principal} from '../ports/bootstrap.js';
import type {ObjectValue} from '../ports/synchronization.js';
class PendingReconcile extends Error {}
const matches=(actual:ObjectValue,expected:ObjectValue)=>Object.entries(expected).every(([k,v])=>sortedVoiceJson(actual[k]??null)===sortedVoiceJson(v));
// 管理端核对列表只返回最近待核对的 100 个任务；多取 1 个判断是否被截断（PG14）。
const adminViewLimit=100;
export class VoiceBindingsService {
 private tasks=new Set<Promise<void>>();
 constructor(private readonly service:BusinessVoicesService){}
 private get repo(){return this.service.repository;}private get options(){return this.service.options;}private get cloud(){return this.options.cloud;}
 async registration(p:VoicePrincipal,id:unknown){const job=await this.service.job(p,id);if(job.kind!=='registration')fail('not_found','只能绑定自己注册的音色。');const row=await this.repo.read(db=>db.registration(job.remote_id));if(!row)return fail('not_found','注册音色不存在。');return row;}
 async view(p:VoicePrincipal,id:unknown){const registered=await this.registration(p,id),b=p.binding,rows=await this.repo.read(db=>db.bindings({device:p.user,voice:registered.voice_code,active:true}));
  const row=rows.find(r=>r.app_id===b.application_id);let status=row?.state??'not_bound',message=row?.message??'';
  if(status==='unbinding')status='pending';
  if(row&&status==='ready'&&(row.config_version!==b.config_version||row.assignment_version!==b.assignment_version||registered.state!=='completed')){status='failed';message='APP配置或SK归属已变化，请重新绑定当前APP。';}
  if(!row&&rows.length){status='failed';message='音色曾绑定其他APP；可绑定当前APP或解除全部旧绑定。';}
  const configuration=voiceConfigurationId(b.application_id,registered.voice_code||''),available=status==='ready'&&(this.options.lazyVoice||(b.configurations??[]).some((c:ObjectValue)=>c.id===configuration&&c.available));
  if(status==='ready'&&!available){status='failed';message='音色路由尚未就绪，请重新绑定。';}
  return {binding_status:status,configuration_id:available?configuration:null,available:!!available,has_binding:!!rows.length,message};
 }
 status(row:ObjectValue):ObjectValue{const result=Object.fromEntries(Object.entries(JSON.parse(row.result||'{}')).filter(([k])=>!k.startsWith('_')));Object.assign(result,{id:row.id,kind:row.kind,status:row.state});if(row.state==='pending_reconcile')Object.assign(result,{binding_status:'pending_reconcile',configuration_id:null,message:'上游操作结果待核实，不会自动重复创建或删除。'});return result;}
 private async finish(id:string,state:string,result:ObjectValue){await this.repo.transaction(async db=>{const row=await db.job(id),internal=Object.fromEntries(Object.entries(JSON.parse(row?.result||'{}')).filter(([k])=>k.startsWith('_')));await db.updateJob(id,{state,result:JSON.stringify({...internal,...result})});});}
 async start(p:VoicePrincipal,actor:Principal,request:ObjectValue){
  if(Object.keys(request).sort().join(',')!=='action,operation_id,voice_id')fail('invalid','音色绑定只接受当前注册音色，APP和SN由服务器确定。');
  const kind=request.action,registered=await this.registration(p,request.voice_id),code=registered.voice_code;
  const {identity,old}=await this.service.reserve(p,request,kind,code||'');if(old)return this.status(old);
  try{
   if(registered.state!=='completed'||!code)fail('conflict','音色尚未注册成功或正在删除。');
   await this.cloud.withAdmission(async()=>{
    if(this.cloud.active())fail('conflict','已有上游配置同步正在进行，请稍后绑定或解绑。');
    const app=await this.options.access.application(actor,p.binding.application_id);
    if(kind==='binding'&&(app.version!==p.binding.config_version||app.disabled))fail('conflict','APP最新配置尚未同步，请先完成应用同步。');
    await this.repo.transaction(async db=>{
     const current=await db.registration(registered.id);if(!current||current.state!=='completed')fail('conflict','音色正在删除或已不可用。');
     if(await db.pendingBinding(p.user,code))fail('conflict','此音色绑定正在处理或结果待核实，请查询原任务。');
     if(kind==='binding')await db.upsertBinding({device_id:p.user,app_id:app.id,voice_code:code,registration_id:registered.id,config_version:app.version,assignment_version:p.binding.assignment_version,operation_id:identity});
     else await db.updateBindings({device:p.user,voice:code,notUnbound:true},{state:'unbinding',operation_id:identity,message:''});
     await db.updateJob(identity,{state:'running',result:JSON.stringify({binding_status:'pending',configuration_id:null,_dispatch_version:1})});
    },true);
    this.cloud.reserveExternal({id:identity,actor_id:actor.id,target:JSON.stringify({action:kind,private_voice_job:identity})});
    const task=Promise.resolve().then(()=>this.run(p,actor,identity,kind,code,app));this.tasks.add(task);void task.finally(()=>this.tasks.delete(task)).catch(()=>{});
   });
  }catch(error){await this.repo.transaction(db=>db.updateBindings({operation:identity,states:['pending','unbinding']},{state:'failed',message:'绑定任务未启动。'}));await this.cloud.withAdmission(async()=>this.cloud.releaseExternal(identity));await this.finish(identity,'failed',{binding_status:'failed',configuration_id:null,message:'绑定操作未提交，请检查音色或当前APP配置。'});throw error;}
  return this.status(await this.service.job(p,identity));
 }
 private async checkCurrent(p:VoicePrincipal,app:ObjectValue){const current=await this.options.access.resolve(null,p.key_id),b=current.binding;if(b.application_id!==app.id||b.config_version!==app.version||b.assignment_version!==p.binding.assignment_version)fail('conflict','处理期间APP或SK归属已变化，请重新绑定。');const row=await this.repo.read(db=>db.app(app.id));if(!row||row.version!==app.version)fail('conflict','处理期间APP配置发生变化，请同步最新配置后重新绑定。');}
 private async mutate(body:ObjectValue,actor:Principal,sn:string,id:string){const operation=randomUUID();
  await this.repo.transaction(async db=>{const row=await db.job(id),result=JSON.parse(row?.result||'{}');(result._upstream_operations??=[]).push(operation);(result._operation_fields??={})[operation]=body.fields??{};await db.updateJob(id,{result:JSON.stringify(result)});});
  let result:ObjectValue;try{result=await this.cloud.mutate({operation_id:operation,...body},actor,sn);}catch(error){if(error instanceof ManagementFailure||error&&typeof error==='object'&&'status'in error)throw error;throw new PendingReconcile();}
  if(['uncertain','running'].includes(result.status))throw new PendingReconcile();if(result.status!=='completed')fail('upstream',result.result?.message??'上游拒绝绑定操作。');return result;
 }
 async adminView(actor:Principal,id?:string){if(actor.role!=='superadmin')fail('forbidden','只有超级管理员可以核对上游未知操作。');const found=await this.repo.read(db=>db.adminJobs(id,adminViewLimit+1)),rows=found.slice(0,adminViewLimit);if(id&&!rows.length)fail('not_found','绑定任务不存在。');const items=[];for(const row of rows){const data=JSON.parse(row.result||'{}'),operations=[];for(const operation of data._upstream_operations??[]){const j=await this.cloud.operation(operation);operations.push(j?{id:j.id,action:j.action,sn:j.sn,app_code:j.app_code,status:j.status,result:j.result}:{id:operation,status:'not_submitted'});}items.push({...this.status(row),device_id:row.user_id,tenant_id:row.tenant_id,voice:row.voice_code,operations});}return {items,has_more:found.length>adminViewLimit};}
 private async catalog(sn:string){const items:Record<string,ObjectValue>={},seen=new Set<string>();for(let page=1;page<=50;page++){const result=await this.cloud.listApps(sn,page,20),rows=result.data;if(!Array.isArray(rows)||rows.some(r=>!r||typeof r!=='object'||!r.ai_app_code))fail('upstream','上游应用目录不完整，未解除未知状态。');const signature=JSON.stringify(rows.map((r:ObjectValue)=>r.ai_app_code).sort());if(rows.length&&seen.has(signature))fail('upstream','上游分页重复，不能确认子应用已删除。');seen.add(signature);for(const row of rows)items[row.ai_app_code]=row;if(rows.length<20)return items;}return fail('upstream','上游应用目录超出核对范围，未解除未知状态。');}
 async reconcile(actor:Principal,body:unknown){
  if(actor.role!=='superadmin')fail('forbidden','只有超级管理员可以核对上游未知操作。');
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['job_id','children'].includes(k)))fail('invalid','需要绑定任务编号，可提供已确认的创建operation与子应用Code映射。');
  const input=body as ObjectValue,id=this.service.uuid(input.job_id),children=Object.hasOwn(input,'children')?input.children:{};
  if(!children||typeof children!=='object'||Array.isArray(children)||children instanceof Number||Object.keys(children).length>1000)fail('invalid','子应用核对映射格式不正确。');
  return this.cloud.withAdmission(async()=>{
   if(this.cloud.active())fail('conflict','仍有同步正在进行，请等待后核对。');
   const {row,bindings}=await this.repo.read(async db=>({row:(await db.adminJobs(id))[0],bindings:await db.bindings({operation:id})}));
   if(!row)return fail('not_found','绑定任务不存在。');const result=JSON.parse(row.result||'{}');if(result.reconciled)return this.status(row);
   if(row.state!=='pending_reconcile'||!bindings.length)fail('conflict','仅可核对结果未知的绑定任务。');
   const operations:string[]=result._upstream_operations??[];if(!operations.length&&result._dispatch_version!==1)fail('conflict','旧任务缺少操作关联证据，请先人工核实，不能直接解锁重试。');
   if(Object.keys(children).some(k=>!operations.includes(k)))fail('invalid','子应用映射包含不属于本任务的operation。');
   const owner:Principal={id:row.tenant_id,name:'',role:row.tenant_id==='root'?'superadmin':'dealer'};
   for(const operation of operations){const journal=await this.cloud.operation(operation);if(!journal)continue;if(journal.actor_id!==row.tenant_id||!['create','update','delete'].includes(journal.action))fail('conflict','上游操作归属不匹配，未解锁。');if(journal.status==='failed')continue;
    const sn=journal.sn,action=journal.action;let code=journal.app_code;this.cloud.checkSn(sn);
    await this.cloud.lockSn(sn,async()=>{
     let outcome=JSON.parse(journal.result||'{}'),status:string;
     if(action==='create'){
      code=children[operation]||outcome.data?.ai_app_code;if(typeof code!=='string'||!code.startsWith('app_u_')||[...code].length>128)fail('conflict','创建结果未知；请先在上游确认子应用Code，再通过children关联，不能盲目重建。');
      const actual=(await this.cloud.app(sn,code)).data,expected=result._operation_fields?.[operation];if(!expected||typeof expected!=='object'||Array.isArray(expected)||!Object.keys(expected).length||!matches(actual,expected))fail('conflict','子应用配置与原创建请求不一致，拒绝接管。');
      const binding=bindings[0]!,existing=(await this.repo.read(db=>db.routes({sn,code})))[0];if(existing&&(existing.app_id!==binding.app_id||existing.voice_code!==row.voice_code))fail('conflict','子应用已映射其他配置，拒绝接管。');
      await this.cloud.recordApp(owner,sn,code);await this.cloud.recordVoiceRoute(binding.app_id,row.voice_code,sn,code,0);outcome={data:{ai_app_code:code},message:'管理员回读核实创建结果；等待原SK重新启用。'};status='completed';
     }else if(action==='delete'){
      if(Object.hasOwn(await this.catalog(sn),code)){status='failed';outcome={message:'完整上游目录确认子应用仍存在；原SK可重新解绑。'};}
      else{await this.repo.transaction(db=>db.removeRoutes({sn,code,voice:row.voice_code}));await this.cloud.removeApp(sn,code);await this.cloud.forgetApp(sn,code);status='completed';outcome={message:'完整上游目录确认子应用不存在，已回收本地引用。'};}
     }else{const actual=(await this.cloud.app(sn,code)).data;if(actual.timbre_code!==row.voice_code)fail('conflict','待核对子应用音色不匹配，请人工检查，未解锁。');status='failed';outcome={message:'已回读原子应用；原SK可重新启用并同步当前APP配置。'};}
     await this.cloud.finishOperation(operation,status,outcome);
    });
   }
   const message='上游结果已核对；未自动重发，请由原SK用新的操作编号重新启用或解除绑定。';
   await this.repo.transaction(async db=>{await db.updateBindings({operation:id,states:['pending_reconcile']},{state:'failed',message});await db.audit(actor.id,'reconcile_voice_binding',row.user_id);});
   await this.finish(id,'failed',{binding_status:'failed',configuration_id:null,reconciled:true,message});return this.status((await this.repo.read(db=>db.job(id)))!);
  });
 }
 private async bind(p:VoicePrincipal,actor:Principal,id:string,code:string,app:ObjectValue){
  if(this.options.snapshotVoice)await this.options.preview.prepareVoice(code);
  for(const sn of this.options.lazyVoice?[]:await this.cloud.provisionSns()){
   await this.checkCurrent(p,app);await this.cloud.lockSn(sn,async()=>{
    const route=(await this.repo.read(db=>db.routes({app:app.id,voice:code,sn})))[0],current=(await this.cloud.app(sn,route?.code??this.cloud.appCode)).data;
    const fields={...this.cloud.applicationFields(app,current),timbre_code:code};let child:string;
    if(route){child=route.code;if(!matches(current,fields))await this.mutate({action:'update',sn,app_code:child,fields},actor,sn,id);}
    else{const creation:ObjectValue={action:'create',fields};if(actor.role==='superadmin')Object.assign(creation,{sn,app_code:this.cloud.appCode});const reply=await this.mutate(creation,actor,sn,id);try{child=reply.result.data.ai_app_code;await this.cloud.recordVoiceRoute(app.id,code,sn,child,0);}catch{throw new PendingReconcile();}}
    try{const actual=(await this.cloud.app(sn,child)).data;if(!matches(actual,fields))throw new PendingReconcile();await this.cloud.recordVoiceRoute(app.id,code,sn,child,app.version);}catch{throw new PendingReconcile();}
   });
  }
  await this.checkCurrent(p,app);await this.repo.transaction(async db=>{const d=await db.device(p.user),a=await db.app(app.id);if(!d||d.disabled||d.app_id!==app.id||d.assignment_version!==p.binding.assignment_version||!a||a.disabled||a.version!==app.version)fail('conflict','提交时APP或SK归属已变化，未授权音色。');await db.updateBindings({device:p.user,app:app.id,voice:code,operation:id},{state:'ready',message:''});},true);
 }
 private async unbind(p:VoicePrincipal,actor:Principal,id:string,code:string){
  const bindings=await this.repo.read(db=>db.bindings({device:p.user,voice:code,operation:id}));for(const binding of bindings){const app=binding.app_id;await this.options.access.resolve(null,p.key_id);
   const routes=await this.repo.read(async db=>await db.shared(app,code,id)?[]:db.routes({app,voice:code}));
   for(const route of routes){const sn=route.sn,child=route.code;await this.cloud.lockSn(sn,async()=>{
    if(await this.repo.read(async db=>await db.shared(app,code,id)||await db.publicRoute(sn,child)))return;
    await this.mutate({action:'delete',sn,app_code:child,confirm:child},actor,sn,id);
    try{await this.repo.transaction(db=>db.removeRoutes({app,voice:code,sn,code:child}));}catch{throw new PendingReconcile();}
   });}
   await this.repo.transaction(db=>db.updateBindings({device:p.user,app,voice:code,operation:id},{state:'unbound',message:''}));
  }
 }
 private async run(p:VoicePrincipal,actor:Principal,id:string,kind:string,code:string,app:ObjectValue){let state='completed',message='',configuration:string|null=null;
  try{if(kind==='binding'){await this.bind(p,actor,id,code,app);configuration=voiceConfigurationId(app.id,code);}else await this.unbind(p,actor,id,code);}
  catch(error){if(error instanceof PendingReconcile){state='pending_reconcile';message='上游操作结果待核实，不会自动重试。';}else{state='failed';message=error instanceof ManagementFailure?error.message:'绑定操作未完成，请检查配置后重试。';}}
  finally{if(state!=='completed')await this.repo.transaction(db=>db.updateBindings({device:p.user,voice:code,operation:id,notUnbound:true},{state,message}));await this.cloud.withAdmission(async()=>{await this.finish(id,state,{binding_status:state==='completed'?(kind==='binding'?'ready':'unbound'):state,configuration_id:configuration,message});this.cloud.releaseExternal(id);});}
 }
 async close(){await Promise.all([...this.tasks]);}
}
