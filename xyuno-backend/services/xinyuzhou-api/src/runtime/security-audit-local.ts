import {Database} from '../data/database.js';

/** Explicit local-only dataset; ordinary audit storage and credentials stay untouched. */
export function localAuditDatabase(value:string|undefined) {
 if(!value)return undefined;
 const url=new URL(value);
 if(url.protocol!=='postgresql:'||url.hostname!=='localhost'||url.pathname!=='/xyuno_security_audit_local'||!/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/.test(url.searchParams.get('host')??''))
  throw Error('安全审计演练只允许使用指定的本机隔离数据库。');
 return new Database(value,'public');
}
export const localAuditSource={kind:'local_rehearsal',label:'历史基底 · 脱敏演练',description:'历史记录保留原始结论；新增检测使用虚拟账号，不代表真实用户行为或供应商实际检测。',batch:'audit-20261202-v1'};
export function withLocalAuditSource(result:unknown) {
 const data=result as Record<string,unknown>;
 if(typeof data.csv==='string')return {...data,data_source:localAuditSource,filename:String(data.filename).replace('.csv','-脱敏演练.csv'),csv:auditSourceCsv(data.csv,String(data.filename).startsWith('用户'))};
 return {...data,data_source:localAuditSource};
}

// Preserve quoted newlines while appending provenance to each exported record.
function auditSourceCsv(csv:string,users:boolean) {
 let quoted=false,start=0,index=0,result='';
 for(let at=0;at<csv.length;at++){
  if(csv[at]==='"'){
   if(quoted&&csv[at+1]==='"'){at++;continue;}
   quoted=!quoted;
  }
  if(!quoted&&csv.slice(at,at+2)==='\r\n'){
   const record=csv.slice(start,at),source=index===0?'数据来源':users?'隔离数据集（历史记录与虚拟账号）':record.startsWith('"brief_')?'脱敏模拟（虚拟账号）':'历史记录（保留原始结论）';
   result+=record+',"'+source+'"\r\n';index++;at++;start=at+1;
  }
 }
 return result+csv.slice(start);
}
