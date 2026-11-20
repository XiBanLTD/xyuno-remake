import type {AccountsRepository,AccountCredentials,AccountTransaction} from '../ports/accounts.js';
import type {Principal} from '../ports/bootstrap.js';
import {ManagementFailure} from './errors.js';
const fields:Record<string,string[]>={create_dealer:['name'],set_plan:['dealer_id','expires_at','max_apps','max_devices','concurrency','concurrency_max','concurrency_editable','request_quota'],rotate_login:['dealer_id'],disable_dealer:['dealer_id','disabled']};
function invalid(message:string):never{throw new ManagementFailure('invalid',message);}
function number(value:unknown,min=0,max=1000000){if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>max)invalid('额度或有效期数值不正确。');return value;}
// Python str.strip includes these controls, but not the BOM stripped by JS trim.
const stripName=(value:string)=>value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu,'');
const truthy=(value:unknown)=>value instanceof Number?Boolean(value.valueOf()):Array.isArray(value)?value.length>0:value!==null&&typeof value==='object'?Object.keys(value).length>0:Boolean(value);
export class AccountsService {
 constructor(private readonly repository:AccountsRepository,private readonly credentials:AccountCredentials){}
 async applicationAccess(actor: Principal, appId: string) {
   const dealerId = actor.role === 'superadmin' ? undefined : actor.id;
   return { applications: await this.repository.applicationAccess(appId, dealerId) };
 }
 async mutate(actor:Principal,input:unknown):Promise<Record<string,unknown>>{
 if(!['superadmin','dealer'].includes(actor.role))throw new ManagementFailure('forbidden','设备不能调用管理接口。');
 if(!input||typeof input!=='object'||Array.isArray(input))invalid('请求必须是对象。');
 let body=input as Record<string,unknown>;
 if(body.action==='create_account'&&(body.role==='admin'||body.role==='dealer'))body={action:'create_dealer',name:body.name};
 const action=String(body.action);
 if(!fields[action]||Object.keys(body).some(k=>k!=='action'&&!fields[action]!.includes(k)))invalid('不支持的操作或字段。终端设备不再创建用户账号。');
 for(const f of ['max_devices','request_quota'])if(f in body&&body[f]!==0)invalid('当前不设置 SK 数量或请求额度限制。');
 return this.repository.transaction(async repo=>{
 let target=body.dealer_id as string;const result:Record<string,unknown>={};
 const getPlan=async()=>{const p=await repo.plan(target??'');if(!p)throw new ManagementFailure('not_found','代理商不存在。');return p;};
 if(action==='set_plan'&&actor.role==='dealer'){
 if(target!==actor.id||Object.keys(body).some(k=>!['action','dealer_id','concurrency'].includes(k)))throw new ManagementFailure('forbidden','代理商只能修改自己账号的总并发。');
 const plan=await getPlan();if(!plan.concurrency_editable)throw new ManagementFailure('forbidden','超级管理员尚未开放代理商自行调整并发。');
 const limit=number(body.concurrency,1,plan.concurrency_max||1000000);await repo.updatePlan(target,'concurrency',limit);return {dealer_id:target,concurrency:limit};
 }
 if(actor.role!=='superadmin')throw new ManagementFailure('forbidden','只有超级管理员可管理代理商及其权益。');
 if(action==='create_dealer'){
 target='dealer_'+this.credentials.hex(12);
 if(typeof body.name!=='string'||[...stripName(body.name)].length<1||[...stripName(body.name)].length>80)invalid('名称应为 1～80 个字符。');
 await repo.create(target,stripName(body.name));Object.assign(result,await this.issue(repo,target));
 }else{
 const plan=await getPlan();
 if(action==='rotate_login'){if(target==='root')invalid('超级管理员继续使用服务器管理口令。');Object.assign(result,await this.issue(repo,target));}
 else if(action==='disable_dealer'){if(target==='root')invalid('不能停用超级管理员。');if(typeof body.disabled!=='boolean')invalid('启停标记必须是布尔值。');await repo.disable(target,Number(body.disabled));}
 else{
 let maximum='concurrency_max'in body?number(body.concurrency_max):plan.concurrency_max;
 if(plan.owner_role==='superadmin'&&maximum!==0)invalid('超级管理员总并发不限，请使用 0。');
 let limit:number|undefined;
 if('concurrency'in body){limit=number(body.concurrency);if(!('concurrency_max'in body)&&plan.owner_role!=='superadmin'&&limit>maximum)maximum=limit;
 if(plan.owner_role==='superadmin'&&limit!==0)invalid('超级管理员总并发不限，请使用 0。');
 if(plan.owner_role!=='superadmin'&&maximum&&limit>maximum)invalid('当前并发不能超过代理商并发上限。');}
 if(plan.owner_role!=='superadmin'&&maximum&&plan.concurrency>maximum&&limit===undefined)invalid('并发上限不能低于当前并发。');
 await repo.updatePlan(target,'concurrency_max',maximum);
 if('concurrency_editable'in body){if(plan.owner_role==='superadmin'&&truthy(body.concurrency_editable))invalid('超级管理员不需要开放自身并发设置。');if(typeof body.concurrency_editable!=='boolean')invalid('代理商并发调整开关必须是布尔值。');}
 for(const key of fields.set_plan!)if(!['dealer_id','concurrency_max','concurrency_editable'].includes(key)&&key in body)await repo.updatePlan(target,key,number(body[key],0,key==='expires_at'?4102444800:1000000));
 if('concurrency_editable'in body)await repo.updatePlan(target,'concurrency_editable',Number(body.concurrency_editable));
 }}
 result.dealer_id=target;await repo.audit(actor.id,action,target);return result;
 });
 }
 private async issue(repo:AccountTransaction,target:string){const kid=this.credentials.hex(12),key='mk-'+kid+'.'+this.credentials.hex(32);await repo.issue(target,kid,this.credentials.digest(key),this.credentials.now()+3650*86400);return {issued_login:key,key_id:kid};}
}
