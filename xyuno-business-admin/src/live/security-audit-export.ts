import {adminRequest,download,str} from './infra/api';
import {auditDemoRead} from './security-audit-demo';
/** Exports the server-filtered dataset, or the isolated fixture while previewing. */
export async function downloadAuditCsv(token:string,path:string,demo:boolean):Promise<number>{
 const result=demo?auditDemoRead(path):await adminRequest(token,'product/security-audit'+path);
 if(typeof result.csv!=='string'||typeof result.filename!=='string')throw new Error('导出结果无效，请重新读取后重试。');
 download(result.filename,result.csv,str(result.content_type)||'text/csv;charset=utf-8');
 return Number(result.record_count);
}
