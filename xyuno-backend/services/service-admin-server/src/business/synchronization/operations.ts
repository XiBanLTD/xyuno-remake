import {createHash,timingSafeEqual} from 'node:crypto';
import {ManagementFailure} from '../errors.js';
import type {Principal} from '../../ports/bootstrap.js';
import type {AdmissionLock,ObjectValue,SyncStore} from '../../ports/synchronization.js';
import {JournalConstraintError} from '../../ports/synchronization.js';
import {SynchronizationResources,root} from './resources.js';
import {appFields,fail,object,pythonJson,pythonEqual,summary,UpstreamManagementError} from './values.js';
const hash=(value:unknown)=>createHash('sha256').update(pythonJson(value)).digest('hex');
export class OperationsService {
 constructor(readonly resources:SynchronizationResources,private readonly store:SyncStore,private readonly lock:AdmissionLock,private readonly admission:AdmissionLock,private readonly isSyncActive:()=>boolean){}
 async mutate(input:unknown,actor:Principal,allocatedSn?:string):Promise<ObjectValue>{
  if((actor.role as string)==='user')fail('forbidden','用户不能修改应用或设备配置。');
  if(!object(input)||Object.keys(input).some(k=>!['operation_id','action','sn','app_code','fields','confirm'].includes(k)))fail('invalid','操作参数不正确。');
  const body={...input},r=this.resources;
  if(actor.role==='dealer'&&body.action==='create'){
   if(body.sn||body.app_code)fail('forbidden','创建应用的上游模板和设备由平台分配。');
   const previous=await r.journal.operation(body.operation_id);let assigned:string;
   if(previous){if(previous.actor_id!==actor.id)fail('conflict','操作编号已用于其他账号。');assigned=previous.sn;}
   else if(allocatedSn){assigned=r.sn(allocatedSn);if(!(await r.licenses([assigned])).items.some((x:ObjectValue)=>x.binding_matches&&x.biz_status==='available'))fail('conflict','指定的上游设备当前不可用于创建配置子应用。');}
   else{const available=(await r.licenses()).items.filter((x:ObjectValue)=>x.binding_matches&&x.biz_status==='available').map((x:ObjectValue)=>String(x.sn));if(!available.length)fail('conflict','没有可用的已激活设备用于创建子应用。');const owned=await r.access.owners(root);assigned=available.sort((a:string,b:string)=>owned.filter(x=>x.sn===a).length-owned.filter(x=>x.sn===b).length)[0]!;}
   body.sn=assigned;body.app_code=r.config.appCode;
  }
  const operation=body.operation_id;
  // Python UUID accepts canonical, compact hex, braces and urn forms; preserve caller spelling as journal ID.
  if(typeof operation!=='string'||!/^[a-fA-F0-9]{32}$/.test(operation.replace(/^urn:uuid:/,'').replace(/^\{|\}$/g,'').replaceAll('-','')))fail('invalid','缺少有效的操作编号。');
  const action=body.action;if(!['activate','create','update','delete','clear_memory'].includes(action))fail('invalid','不支持该操作。');
  if(actor.role!=='superadmin'&&action==='activate')fail('forbidden','只有超级管理员可激活 License。');
  const sn=r.sn(body.sn),code=body.app_code===undefined?'':body.app_code;if(typeof code!=='string')fail('invalid','应用 Code 格式错误。');
  if(action!=='create')await r.access.requireApp(actor,sn,code,true);
  if(['activate','delete','clear_memory'].includes(action)&&body.confirm!==(action==='activate'?sn:code))fail('invalid','确认内容与操作目标不一致。');
  if(action==='create'&&code!==r.config.appCode)fail('invalid','请使用当前 keys 配置的父应用。');
  if(['update','delete','clear_memory'].includes(action)&&!code.startsWith('app_u_'))fail('invalid','仅支持修改、删除或清理用户子应用 app_u_*。');
  const fields=appFields(body,action==='create'),fingerprint=hash({...body,actor_id:actor.id});
  let replay;try{replay=await this.lock.run(()=>this.store.withVoiceGuard(fields,()=>r.journal.reserve({id:operation,fingerprint,action,sn,app_code:code,status:'running',actor_id:actor.id})));}catch(error){if(error instanceof JournalConstraintError)fail('conflict',error.constraint==='fingerprint'?'操作编号已用于其他内容。':'该设备有正在执行或结果待核实的操作，请先查看操作记录。');throw error;}
  if(replay)return replay;return this.execute(actor,operation,action,sn,code,fields);
 }
 private async execute(actor:Principal,operation:string,action:string,sn:string,code:string,fields:ObjectValue){
  const r=this.resources;let status='failed',wrote=false,result:ObjectValue;
  try{const current=(await r.licenses([sn])).items[0];if(!current.binding_matches)fail('conflict','SN 的 License/SKU 绑定不一致，未执行操作。');
   if(action==='activate'){
    if(current.status==='activated'){result={message:'设备已正式激活，无需重复操作。',device:current};status='completed';}
    else{if(current.formal_activated_count||!['bound','informal_activated','activate_ended'].includes(current.status))fail('conflict','设备当前状态不允许正式激活。');wrote=true;const reply=await r.manager.post('/sn/action/activate',{sku_code:r.config.sku,sn_list:[sn],activate_type:'formal'},true);const after=(await r.licenses([sn])).items[0],verified=after.status==='activated'&&after.biz_status==='available'&&after.binding_matches;status=verified?'completed':'uncertain';result={message:verified?'正式激活已核实。':'激活结果待核实，请刷新状态。',request_id:reply.request_id??null,device:after};}
   }else{
    await r.app(sn,code);wrote=true;const path=action==='clear_memory'?'/app/memory/delete':'/app/management/'+action;
    const reply=await r.manager.post(path,{ai_app_code:code,sn,...(['create','update'].includes(action)?fields:{})},true);result=summary(reply);
    if(action==='create'){await r.access.recordApp(actor,sn,result.data?.ai_app_code);await r.journal.put('app',sn+':'+result.data.ai_app_code,r.clean({ai_app_code:result.data.ai_app_code,...fields}));}
    else if(action==='delete'){await r.access.removeApp(sn,code);await r.journal.forget(sn,code);await this.store.deleteDraft(sn,code);const catalog=await r.journal.get('catalog','all');if(catalog){catalog.data.items=catalog.data.items.filter((x:ObjectValue)=>x.ai_app_code!==code);await r.journal.put('catalog','all',catalog.data);}}
    result.message='云端已接受操作；音色和变量在下次进入对话后生效。';status='completed';
   }
  }catch(error){
   if(error instanceof UpstreamManagementError){status=error.uncertainWrite?'uncertain':'failed';if(wrote&&action==='activate'&&!error.code)status='uncertain';result={message:status==='uncertain'?'操作结果待核实，请先查询云端状态，勿重复提交。':'云端拒绝操作，请检查应用权限和设备状态。',code:error.code,request_id:error.requestId};}
   else if(error instanceof ManagementFailure){status=wrote?'uncertain':'failed';result={message:error.message};}
   else{status=wrote?'uncertain':'failed';result={message:'操作未能确认完成，请查看云端状态。'};}
  }
  result=r.clean(result);await r.journal.finish(operation,status,result);return {operation_id:operation,status,result};
 }
 async reconcile(input:unknown,actor:Principal){
  if(actor.role!=='superadmin')fail('forbidden','只有超级管理员可核实未确认的云端操作。');
  if(!object(input)||Object.keys(input).sort().join(',')!=='confirm,fields,operation_id'||input.confirm!==input.operation_id)fail('invalid','请确认需要核实的原操作编号。');
  const fields=appFields(input,true),r=this.resources;
  return this.admission.run(()=>this.lock.run(async()=>{
   if(this.isSyncActive())fail('conflict','已有云端同步正在进行，请结束后再核实。');
   const row=await r.journal.operation(input.operation_id);if(!row||row.action!=='create'||row.status!=='uncertain')fail('conflict','仅可核实结果未知的创建操作。');
   const previous=JSON.parse(row.result||'{}');if(await r.journal.running(row.sn))fail('conflict','该设备仍有操作正在执行，请稍后核实。');r.sn(row.sn);
   if(Date.now()-Date.parse(row.created_at)<300000)fail('conflict','创建操作尚未超过五分钟，不能排除云端仍在执行。');
   const digest=hash({operation_id:row.id,action:'create',sn:row.sn,app_code:row.app_code,fields,actor_id:row.actor_id});
   if(digest.length!==row.fingerprint.length||!timingSafeEqual(Buffer.from(digest),Buffer.from(row.fingerprint)))fail('conflict','核实参数与原操作指纹不一致，未解除阻塞。');
   if(previous.reconciliation?.kind==='verified_absent')return {operation_id:row.id,status:row.status,replayed:true,reconciliation:previous.reconciliation};
   const snapshot=async()=>{const codes=new Set<string>();let finished=false;for(let page=1;page<=100;page++){
    const reply=await r.manager.post('/app/management/getBySn',{sn:row.sn,page_index:page,page_size:20}),items=reply.data;
    if(!Array.isArray(items)||items.length>20)fail('upstream','云端目录不完整，不能核实。');
    for(const item of items){const code=object(item)?item.ai_app_code:null;if(typeof code!=='string'||!/^app_[tu]_/.test(code)||codes.has(code))fail('upstream','云端目录重复或格式异常，不能核实。');codes.add(code);}if(items.length<20){finished=true;break;}}
    if(!finished)fail('conflict','云端目录超过核实范围，未解除阻塞。');if(!codes.has(row.app_code))fail('upstream','云端目录缺少原父应用，不能证明查询范围完整。');
    const details=[];for(const code of [...codes].sort()){if(!code.startsWith('app_u_'))continue;const actual=(await r.manager.post('/app/management/get',{sn:row.sn,ai_app_code:code})).data;if(!object(actual)||actual.ai_app_code!==code)fail('upstream','云端应用回读不一致，不能核实。');if(Object.keys(fields).some(k=>!(k in actual)))fail('upstream','云端应用字段缺失，不能排除创建已成功。');if(Object.keys(fields).every(k=>pythonEqual(actual[k],fields[k])))fail('conflict','云端存在匹配应用，需核实资源归属，不能按不存在解除阻塞。');details.push({code,fields:Object.fromEntries(Object.keys(fields).map(k=>[k,actual[k]]))});}return {count:codes.size,sha256:hash(details)};
   };
   const first=await snapshot();await new Promise(resolve=>setTimeout(resolve,1000));const second=await snapshot();if(pythonJson(first)!==pythonJson(second))fail('conflict','两次云端回读不一致，请稍后重新核实。');
   const proof={kind:'verified_absent',actor_id:actor.id,checked_at:new Date().toISOString().replace('Z','+00:00'),input_fingerprint:digest,catalog:second,checks:2,message:'两次完整回读未发现匹配资源；仅解除设备阻塞，原创建结果与原同步仍保持待核实，未重放请求。'};
   if(!await r.journal.reconcile(row.id,row.result,{...previous,reconciliation:proof}))fail('conflict','操作记录已经改变，未解除阻塞。');return {operation_id:row.id,status:row.status,replayed:false,reconciliation:proof};
  }));
 }
}
