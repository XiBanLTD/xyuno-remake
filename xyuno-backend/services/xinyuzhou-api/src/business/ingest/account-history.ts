import type {AccountHistoryStore} from '../ports/account-history.js';
import type {UserSummaries,SummaryActor} from './user-summaries.js';
import {requireValue} from '../rules.js';
function validTimestamp(value:string){
 const m=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?([+-])(\d{2})(?::(\d{2}))?$/.exec(value);
 if(!m)return false;
 const [year,month,day,hour,minute,second]=m.slice(1,7).map(Number);
 const days=[31,year%4===0&&(year%100!==0||year%400===0)?29:28,31,30,31,30,31,31,30,31,30,31];
 return year>=1&&month>=1&&month<=12&&day>=1&&day<=days[month-1]&&hour<=23&&minute<=59&&second<=59&&Number(m[8])<=15&&Number(m[9]??0)<=59;
}
export class AccountHistory {
 constructor(private readonly users:UserSummaries,private readonly store:AccountHistoryStore){}
 async list(actor:SummaryActor & {id:string},id:string,query:{limit:string|null;cursor:string|null}){
  const account=await this.users.detail(actor,id);
  const limit=Number(query.limit??30),after=query.cursor??'';
  requireValue(Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'invalid_pagination','分页参数无效。');
  if(after){
   let tuple:unknown;try{tuple=JSON.parse(after);}catch{requireValue(false,'invalid_pagination','分页参数无效。');}
   requireValue(Array.isArray(tuple)&&tuple.length===4&&tuple.every(v=>typeof v==='string')&&validTimestamp(tuple[0]),'invalid_pagination','分页参数无效。');
  }
  if(!account.tenant_id)return {items:[],next_cursor:null};
  const rows=await this.store.list(account.tenant_id,id,actor.role==='superadmin'?null:actor.id,after,limit+1);
  const items=rows.slice(0,limit);
  return {items,next_cursor:rows.length>limit?items[items.length-1].cursor:null};
 }
}
