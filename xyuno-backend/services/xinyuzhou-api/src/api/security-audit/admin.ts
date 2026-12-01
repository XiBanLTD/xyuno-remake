import {BusinessError} from '../errors.js';
import {legacyAsync} from '../failures.js';
import type {AdminRequest} from '../router.js';
import type {SecurityAudit} from '../../business/security-audit/service.js';
export const securityAuditPath=/^\/admin\/v1\/product\/security-audit(?:\/|$)/;
export function securityAuditAdmin(service:SecurityAudit,input:AdminRequest){return legacyAsync(async()=>{
 const path=input.path.replace(/^\/admin\/v1\/product\/security-audit/,'').replace(/\/$/,'');
 if(path==='/settings'&&input.method==='GET')return service.settings(input.actor);
 if(path==='/settings'&&input.method==='PATCH')return service.change(input.actor,input.body);
 if(path==='/connection-check'&&input.method==='POST')return service.connection(input.actor);
 if(path==='/sync'&&input.method==='POST')return service.sync(input.actor);
 if(path==='/dashboard'&&input.method==='GET')return service.dashboard(input.actor,input.url.searchParams.get('dimension')??'all',input.url.searchParams.get('scenario')??'all');
 if(path==='/users'&&input.method==='GET'){
  const p=input.url.searchParams,page=Number(p.get('page')??1),page_size=Number(p.get('page_size')??25),q=p.get('q')??'',risk=p.get('risk')??'all';
  if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(page_size)||page_size<1||page_size>100||q.length>160||q.includes('\0')||!['all','risk'].includes(risk))throw new BusinessError(400,'invalid_query','用户筛选或分页参数无效。');
  return service.users(input.actor,{page,page_size,q,risk:risk as 'all'|'risk'});
 }
 const user=/^\/users\/([^/]+)$/.exec(path);
 if(user&&input.method==='GET'){
  let accountId:string;try{accountId=decodeURIComponent(user[1]);}catch{throw new BusinessError(400,'invalid_account','账号标识无效。');}
  return service.user(input.actor,accountId,input.url.searchParams.get('tenant_id')??undefined);
 }
 if(path==='/records'&&input.method==='GET'){
  const p=input.url.searchParams;const page=Number(p.get('page')??1),size=Number(p.get('page_size')??25),kind=p.get('kind')??'all',linked=p.get('linked')??'',risk=p.get('risk_level')??'',q=p.get('q')??'';
  if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(size)||size<1||size>100||!['all','card','card_context','conversation'].includes(kind)||!['','true','false'].includes(linked)||!['','high','medium','low','none'].includes(risk)||q.length>160)throw new BusinessError(400,'invalid_query','筛选或分页参数无效。');
  return service.list(input.actor,{kind,q,risk_level:risk,linked,page,page_size:size});
 }
 const detail=/^\/records\/([a-f0-9]{64})$/.exec(path);if(detail&&input.method==='GET')return service.detail(input.actor,detail[1]);
 throw new BusinessError(404,'not_found','安全审计接口不存在。');
});}
