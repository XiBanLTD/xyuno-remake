import {createHash} from 'node:crypto';
import {requireValue,fields} from '../rules.js';
import {filingStatuses,type FilingSetting} from '../ports/content-provenance.js';
import {generationProvenance,type ProducerConfig} from './record.js';
import type {ProvenanceStore,ProvenanceActor,ProvenanceScope,ProvenanceMetadata,ProvenanceRecord} from '../ports/content-provenance.js';
export interface ProvenanceCodec{embed(content:Buffer,mime:string,metadata:ProvenanceMetadata):Buffer;read(content:Buffer,mime:string):{metadata:ProvenanceMetadata|null;contentHash:string|null;contentSha1?:string};}
export class ContentProvenance{
 constructor(private readonly store:ProvenanceStore,private readonly config:ProducerConfig,private readonly codec:ProvenanceCodec,private readonly signImage?:(key:string)=>Promise<string|null>,private readonly imageFingerprint?:(key:string)=>Promise<{asset_sha256:string;asset_sha1:string;asset_bytes:number}|null>){}
 private async preview(row:ProvenanceRecord){const {image_object_key,...fields}=row;const result={...fields,...(row.content_type==='image'&&image_object_key?{asset_storage_path:image_object_key}:{}),explicit_label_status:row.explicit_label_status||'unknown',implicit_label_status:row.implicit_label_status||(row.metadata?.ProduceID?'recorded':'missing'),content_sha1:row.content_type==='text'?createHash('sha1').update(Buffer.from(row.content,'utf8')).digest('hex'):null};if(row.content_type==='image'&&image_object_key){if(!this.signImage)return {...result,preview_status:'unavailable',preview_error:'尚未配置图片存储读取授权。'};const url=await this.signImage(image_object_key);return url?{...result,output_url:url,preview_url:url,preview_status:'available'}:{...result,preview_status:'missing',preview_error:'未找到原图。'};}return result;}
 async retainCompletion(account:{id:string;tenant_id:string},requestId:string,model:string,content:string){
 await this.store.retainSynchronous(this.completionRecord(account,requestId,model,content));
 }
 completionRecord(account:{id:string;tenant_id:string},requestId:string,model:string,content:string){
 const source='api:'+account.id+':'+requestId;
 const provenance=generationProvenance(content,source,'completion',model,this.config);
 return {...provenance,tenant_id:account.tenant_id,account_id:account.id,job_id:source,step_name:'completion',conversation_id:null,request_id:requestId,content,content_type:'text',created_at:new Date().toISOString()};
 }
 private scope(a:ProvenanceActor):ProvenanceScope{requireValue(['superadmin','admin','dealer','reviewer'].includes(a.role),'permission_denied','没有生成溯源读取权限。','forbidden');requireValue(a.role==='superadmin'||a.tenant_id,'tenant_required','当前身份没有租户范围。','forbidden');return {superadmin:a.role==='superadmin',tenant_id:a.tenant_id};}
 filingSettings(a:ProvenanceActor){return this.store.filingSettings(this.scope(a)).then(items=>({items}));}
 saveFilingSetting(a:ProvenanceActor,body:unknown){
  const scope=this.scope(a);
  requireValue(['superadmin','admin'].includes(a.role),'permission_denied','没有备案配置修改权限。','forbidden');
  fields(body,['tenant_id','model','status','revision']);
  requireValue(typeof body.tenant_id==='string'&&body.tenant_id.length>0&&body.tenant_id.length<=160,'invalid_filing_setting','租户无效。');
  requireValue(scope.superadmin||body.tenant_id===scope.tenant_id,'permission_denied','不能修改其他租户的备案配置。','forbidden');
  requireValue(typeof body.model==='string'&&body.model.trim().length>0&&body.model.length<=160,'invalid_filing_setting','须选择有明确模型标识的记录。');
  requireValue(filingStatuses.includes(body.status as typeof filingStatuses[number]),'invalid_filing_setting','备案状态无效。');
  requireValue(Number.isSafeInteger(body.revision)&&Number(body.revision)>=0,'invalid_filing_setting','配置版本无效。');
  return this.store.saveFilingSetting(scope,body as FilingSetting,a.id);
 }
 settings(a:ProvenanceActor){this.scope(a);const missing_fields=['producer_name','content_producer'].filter(key=>!this.config[key as keyof ProducerConfig]);return {...this.config,configured:!missing_fields.length,missing_fields,coverage:'仅保留启用后真实模型步骤输出；可接入显式配置的历史快照最终回答，历史记录无标识且不可下载溯源包。新生成文本自动持久化带标识的JSON成品；原文导出不包含标识。PNG支持上传解析。'};}
 list(a:ProvenanceActor,q:Record<string,string>){
 const scope=this.scope(a);
 requireValue(Number.isSafeInteger(Number(q.page||1))&&Number(q.page||1)>0&&Number(q.page||1)<=100000&&Number.isInteger(Number(q.page_size||25))&&Number(q.page_size||25)>0&&Number(q.page_size||25)<=100,'invalid_query','分页参数无效。');
 for(const [key,v] of Object.entries(q))requireValue(v.length<=(key==='user_query'?320:160)&&!v.includes('\0'),'invalid_query','筛选参数无效。');
 for(const k of ['start_date','end_date'])if(q[k])requireValue(/^\d{4}-\d{2}-\d{2}$/.test(q[k])&&q[k]>='0001-01-01'&&Number.isFinite(Date.parse(q[k]))&&new Date(q[k]).toISOString().slice(0,10)===q[k],'invalid_query','日期无效。');
 requireValue(!q.start_date||!q.end_date||q.start_date<=q.end_date,'invalid_query','开始日期不能晚于结束日期。');
 requireValue(!q.content_type||['text','image','audio','video'].includes(q.content_type),'invalid_query','内容类型无效。');
 requireValue(!q.attachment_status||['unlinked','linked'].includes(q.attachment_status),'invalid_query','附件状态无效。');
 requireValue(!q.filing_status||filingStatuses.includes(q.filing_status as typeof filingStatuses[number]),'invalid_query','备案状态无效。');
 const filters=Object.fromEntries(Object.entries(q).map(([key,v])=>[key,v.trim()]));
 return this.store.list(scope,filters).then(async result=>({...result,items:await Promise.all(result.items.map(row=>this.preview(row)))}));
 }
 async detail(a:ProvenanceActor,id:string){const row=await this.store.detail(this.scope(a),id);requireValue(row,'record_not_found','生成记录不存在。','missing');const result=await this.preview(row);if(row.content_type==='image'&&row.image_object_key&&this.imageFingerprint){const fingerprint=await this.imageFingerprint(row.image_object_key);return {...result,...fingerprint};}return result;}
 async original(a:ProvenanceActor,id:string){const row=await this.detail(a,id);requireValue(row.content_type==='text','unsupported_media_type','当前仅支持下载文本原文。');return {file_name:row.id+'.txt',mime_type:'text/plain',content_base64:Buffer.from(row.content,'utf8').toString('base64')};}
 async attachment(a:ProvenanceActor,id:string){const scope=this.scope(a),record=await this.store.detail(scope,id);requireValue(record,'attachment_not_found','附件不存在或没有访问权限。','missing');requireValue(record.configuration_status!=='missing_producer_configuration','producer_not_configured','生成时有效主体未配置，无法下载带标识成品；可显式导出未标识原文。','conflict');const row=await this.store.attachment?.(scope,id);requireValue(row,'attachment_not_found','附件不存在或没有访问权限。','missing');requireValue(createHash('sha256').update(row.content_bytes).digest('hex')===row.artifact_hash,'attachment_hash_mismatch','已存附件摘要不一致，请核对留存记录。','conflict');return {file_name:row.file_name,mime_type:row.mime_type,content_base64:row.content_bytes.toString('base64')};}
 async artifact(a:ProvenanceActor,id:string){const row=await this.detail(a,id);requireValue(row.configuration_status!=='historical_unmarked','historical_content_unmarked','历史记录未留存生成标识，不能创建溯源文件包。','conflict');requireValue(row.configuration_status==='configured'&&row.metadata,'producer_not_configured','生成时有效主体未配置，不能生成带完整主体声明的成品。','conflict');const file=await this.attachment(a,id);requireValue(file.mime_type==='application/json','artifact_not_available','未留存带标识成品，请核对生成记录。','conflict');return {...file,artifact_hash:createHash('sha256').update(Buffer.from(file.content_base64,'base64')).digest('hex')};}
 async inspect(a:ProvenanceActor,body:unknown){const scope=this.scope(a);fields(body,['file_name','mime_type','content_base64','produce_id']);requireValue(typeof body.content_base64==='string','invalid_file','文件须为Base64编码。');requireValue(body.content_base64.length<=7*1024*1024,'file_too_large','文件最大5MB。','payload_too_large');requireValue(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.content_base64),'invalid_file','文件须为有效Base64，最大5MB。');requireValue(typeof body.mime_type==='string'&&['application/json','image/png','image/jpeg','audio/mpeg','text/plain'].includes(body.mime_type),'unsupported_media_type','支持溯源 JSON、JPG、PNG、MP3 和 UTF-8 TXT。');requireValue(body.produce_id===undefined||typeof body.produce_id==='string'&&body.produce_id.length<=160&&!/[\x00-\x1f\x7f]/.test(body.produce_id),'invalid_produce_id','生成编号无效。');const requestedId=typeof body.produce_id==='string'?body.produce_id.trim():'';const payload=Buffer.from(body.content_base64,'base64');requireValue(payload.length>0,'invalid_file','文件为空。');requireValue(payload.length<=5*1024*1024,'file_too_large','文件最大5MB。','payload_too_large');if(body.mime_type==='text/plain'){
 let text:string;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(payload);}catch{requireValue(false,'invalid_file','文本须为有效UTF-8编码。');}
 requireValue(text!.trim().length>0,'invalid_file','文本内容为空。');
 const content_hash=createHash('sha256').update(payload).digest('hex'),matches=(await this.store.matchHistoricalContent(scope,content_hash)).filter(row=>!requestedId||row.produce_id===requestedId||row.metadata?.ProduceID===requestedId);
 return {requested_produce_id:requestedId||null,produce_id_matches:null,content_sha1:createHash('sha1').update(payload).digest('hex'),metadata:null,matches,content_matches:matches.length>0,historical_content_match:matches.length>0,artifact_hash_matches:false,artifact_hash:content_hash,content_hash,status:'missing_metadata',verification:'仅按当前租户可见历史台账精确核对UTF-8原文字节摘要；历史内容匹配不代表文件含生成标识、数字签名或可信来源认证。'};
 }const parsed=this.codec.read(payload,body.mime_type);const artifact_hash=createHash('sha256').update(payload).digest('hex');const produce_id_matches=requestedId&&parsed.metadata?requestedId===parsed.metadata.ProduceID:null;const matchedRows=produce_id_matches!==false&&parsed.metadata&&parsed.contentHash?(await this.store.match(scope,parsed.metadata.ProduceID,parsed.contentHash)).filter(row=>Object.entries(row.metadata??{}).every(([key,value])=>parsed.metadata?.[key as keyof ProvenanceMetadata]===value)):[];const matches=await Promise.all(matchedRows.map(row=>this.preview(row)));const artifacts=await Promise.all(matches.filter(row=>row.configuration_status==='configured'&&row.metadata!==null).map(row=>this.store.attachment?.(scope,row.id)));const artifact_hash_matches=artifacts.some(file=>file?.artifact_hash===artifact_hash);return {requested_produce_id:requestedId||null,produce_id_matches,content_sha1:parsed.contentSha1??null,metadata:parsed.metadata,matches,content_matches:matches.length>0,artifact_hash_matches,artifact_hash,content_hash:parsed.contentHash,status:matches.length?'matched':parsed.metadata?'unmatched':'missing_metadata',verification:'仅按当前租户可见台账核对标识和内容摘要；文件自述标识不等于可信来源。'};}
}
