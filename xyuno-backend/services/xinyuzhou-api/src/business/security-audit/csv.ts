import type {AuditRecordExport,AuditUserExport} from '../ports/security-audit.js';
export const auditExportLimit=5000;
// Quote every cell and neutralize formula prefixes even after whitespace/control characters.
const cell=(value:unknown)=>'"'+String(value??'').replace(/^[\s\u0000-\u001f]*[=+@-]/,match=>"'"+match).replaceAll('"','""')+'"';
const row=(values:unknown[])=>values.map(cell).join(',');
function file(filename:string,headers:string[],rows:unknown[][]){return {filename,csv:'\uFEFF'+[row(headers),...rows.map(row)].join('\r\n')+'\r\n',content_type:'text/csv;charset=utf-8',record_count:rows.length,limit:auditExportLimit};}
export function recordAuditCsv(items:AuditRecordExport[]){return file('安全审计记录.csv',['记录编号','检测时间','检测服务','风险等级','风险标签','供应商建议','关联账号','租户','关联卡片','关联对话'],items.map(item=>[item.id,item.request_time,item.service_code,item.risk_level,item.labels,item.suggestion,item.account_id,item.tenant_id,item.card_id,item.conversation_id]));}
export function userAuditCsv(items:AuditUserExport[]){return file('用户安全行为-近30天.csv',['账号','租户','检测请求','检出风险','风险检出率','检测活跃天','最近检测','输入检测','输出检测','未分类'],items.map(item=>[item.account_id,item.tenant_id,item.record_count,item.risk_count,item.risk_rate,item.active_days,item.last_detected_at,item.input_count,item.output_count,item.unknown_count]));}
