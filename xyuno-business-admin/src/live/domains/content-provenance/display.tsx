import { isValidElement, useState, type ReactNode } from 'react';
import type { BadgeTone } from '@xinyuzhou/admin-ui';
import { Badge } from '@/components/ui/badge';
import { object, str, type Row } from '../../infra/api';
export function normalize(record:Row):Row {return {...record,produce_id:record.produce_id||(['historical_unmarked','existing_image_asset'].includes(str(record.configuration_status))?null:record.id),user_id:record.user_id||record.account_id,text_content:record.text_content||record.content,sha256:record.sha256||record.content_hash,task_id:record.task_id||record.job_id,algorithm_name:record.algorithm_name,content_producer:record.content_producer||object(record.metadata).ContentProducer,explicit_label_status:record.explicit_label_status||'unknown',implicit_label_status:record.implicit_label_status||(object(record.metadata).ProduceID?'recorded':'missing')};}
// Strip only established display prefixes; original IDs remain in requests and tooltips.
export const displayId=(id:unknown)=>str(id).replace(/^(?:history|aigc|task|acc|asset)_/,'');
export function Identifier({id}:{id:unknown}) {return <span title={str(id)}>{displayId(id)||'—'}</span>;}
export function isSimulatedRecord(record:Row) {const source=object(record.source_provenance);return source.synthetic===true&&source.source==='local_development_examples';}
export const recordSource=(record:Row)=>isSimulatedRecord(record)?'本地模拟样例':str(record.source)||'实时生成留存';
export const types: Record<string,string> = {text:'文本',image:'图片',audio:'音频',video:'视频'};
export const value = (v:unknown) => v === null || v === undefined || v === '' ? '—' : str(v);
export const time = (v:unknown) => v ? new Date(str(v)).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '—';
const statusNames: Record<string,string> = {added:'已添加',embedded:'已嵌入',verified:'已验证',pending:'待验证',missing:'未添加',failed:'失败',not_applicable:'不适用',unknown:'未验证',recorded:'元数据已留存'};
const statusTones: Record<string,BadgeTone> = {
  added: 'success',
  embedded: 'success',
  verified: 'success',
  pending: 'info',
  recorded: 'info',
  missing: 'warning',
  unknown: 'warning',
  failed: 'danger',
};
export function LabelStatus({status,className}:{status:unknown;className?:string}) { return <Badge className={className} tone={statusTones[str(status)] || 'neutral'}>{statusNames[str(status)] || value(status)}</Badge>; }
export const filingStatusNames:Record<string,string>={not_recorded:'未留存',algorithm_filed:'已完成算法备案',filing_pending:'备案中',filing_failed:'备案失败'};
const filingTones:Record<string,BadgeTone>={not_recorded:'neutral',algorithm_filed:'success',filing_pending:'info',filing_failed:'danger'};
export function FilingStatus({status,className}:{status:unknown;className?:string}) {const key=str(status)||'not_recorded';return <Badge className={className} tone={filingTones[key]||'neutral'} title="当前租户与模型的人工备案配置；不代表生成时的历史状态，也不表示已联网核验。">{filingStatusNames[key]||'状态未识别'}</Badge>;}
export function Fields({items}:{items:[string,unknown][]}) {return <dl className="dialog-fields">{items.map(([label,v])=><div key={label}><dt>{label}</dt><dd className="break-all">{isValidElement(v)?v:value(v)}</dd></div>)}</dl>;}
const protocolMetadataFields = [
  ['内容属性', 'Label'],
  ['生成主体', 'ContentProducer'],
  ['原始生成内容编号', 'ProduceID'],
  ['内容摘要', 'ReservedCode1'],
  ['传播主体', 'ContentPropagator'],
  ['传播内容编号', 'PropagateID'],
  ['传播扩展信息', 'ReservedCode2'],
] as const;
type DetailField = {label:string; protocol?:string; content:ReactNode; mono?:boolean};
function DetailFields({items}:{items:DetailField[]}) {
  return <dl className="@container grid min-w-0 text-sm">{items.map(({label,protocol,content,mono}) =>
    <div key={label} className="grid min-w-0 gap-1 border-b py-2 last:border-0 @[28rem]:grid-cols-[12rem_minmax(0,1fr)] @[28rem]:gap-4">
      <dt className="flex flex-wrap items-baseline gap-x-1.5 text-muted-foreground"><span>{label}</span>{protocol&&<span>{protocol}</span>}</dt>
      <dd className={`min-w-0 whitespace-pre-wrap break-all leading-5 ${mono?'font-mono':''}`}>{content}</dd>
    </div>
  )}</dl>;
}
function metadataFields(metadata:Row,contentType:unknown):DetailField[] {
  return protocolMetadataFields.map(([label,key])=>({
    label,protocol:key,mono:['ProduceID','ReservedCode1','PropagateID'].includes(key)&&metadata[key]!==null&&metadata[key]!==undefined&&metadata[key]!=='',
    content:!Object.hasOwn(metadata,key)?'未留存':metadata[key]===''?'空值（键已留存）':key==='Label'&&str(metadata[key])==='1'?`1（AI 生成${types[str(contentType)]||'内容'}）`:value(metadata[key]),
  }));
}
export function RecordBody({record}:{record:Row}) {
 record=normalize(record);
 const image=record.content_type==='image',previewUrl=str(record.preview_url);
 const [failedUrl,setFailedUrl]=useState('');
 const canPreview=!!previewUrl&&failedUrl!==previewUrl;
 const metadata=object(record.metadata),historical=record.configuration_status==='historical_unmarked';
 const imageExample=record.configuration_status==='local_image_example';
 const existingImage=image&&(record.configuration_status==='existing_image_asset'||(!record.configuration_status&&str(metadata.Label)!=='1'));
 const references=Array.isArray(record.asset_references)?record.asset_references.map(object):[];
 const associated=(kind:string)=>{const matches=references.filter(item=>item.kind===kind);return matches.length?<div className="grid gap-1">{matches.map(item=><div key={str(item.id)} className="text-xs leading-5">{str(item.name)} · <Identifier id={item.id}/></div>)}</div>:'未关联';};
 const generationValue=(v:unknown)=>v|| (existingImage?'不适用（未关联图片生成记录）':'未留存');
 return <div className="grid min-w-0 gap-4 text-sm">
  <section aria-label="溯源信息" className="grid min-w-0 gap-2 rounded-lg border p-3 sm:p-4">
   <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{existingImage?'素材信息':'溯源信息'}</h3><div className="flex flex-wrap gap-x-4 gap-y-2 text-sm"><span>显式标识：<LabelStatus status={record.explicit_label_status} className="text-sm"/></span><span>隐式标识：<LabelStatus status={record.implicit_label_status} className="text-sm"/></span></div></div>
   {existingImage&&<p className="text-sm text-muted-foreground">已有图片素材，关联文字仅作为内容摘要；未发现对应 AI 图片生成记录。</p>}
   {image&&!canPreview&&<p role="status" className="rounded-md border p-3 text-sm text-muted-foreground">{failedUrl===previewUrl&&previewUrl?'图片文件读取失败，请刷新重试或核对素材。':str(record.preview_error)||'图片暂不可预览。'}</p>}
   {image&&canPreview&&<a href={str(record.preview_url)} target="_blank" rel="noreferrer" className="block"><img src={previewUrl} onError={()=>setFailedUrl(previewUrl)} alt="图片素材大图" className="max-h-[50vh] max-w-full rounded-md border object-contain"/></a>}
   {historical&&<p className="text-sm text-muted-foreground">历史记录未留存标识：正式登记的编号及 TXT 附件不改变原始文件的元数据。</p>}
   <DetailFields items={[
    {label:existingImage?'ProduceID（素材登记编号）':'ProduceID',content:value(record.produce_id)},
    ...(record.registered_at?[{label:existingImage?'素材登记时间':'编号及附件登记时间',content:time(record.registered_at)},{label:'登记说明',content:imageExample?'关联素材与图片生成任务的登记编号。':existingImage?'系统为现有图片登记的稳定身份编号，不代表 AI 生成；未改变原图或添加 AI 元数据。':historical?'编号与 TXT 附件于此时间正式登记；不代表原始文件在生成时已含标识。':record.attachment_mime_type==='application/json'?'带标识的 JSON 成品已持久化，下载返回留存文件字节。':'原文附件已留存，生成主体未配置时不提供带标识成品。'}]:[]),
    ...(!existingImage?metadataFields(metadata,record.content_type):[]),
    {label:'算法名称',content:existingImage?'不适用':value(record.algorithm_name||'未配置')},
    ...(historical?[{label:'实际请求模型',content:value(record.model)}]:[]),
    {label:existingImage?'素材更新时间':historical?'原任务创建时间':'生成时间',content:time(record.created_at)},
    {label:'内容类型',content:types[str(record.content_type)]||value(record.content_type)},
    {label:existingImage?'关联文字摘要':imageExample?'图片说明':'内容预览',content:record.text_content?<pre tabIndex={0} aria-label="留存内容预览" className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 font-sans text-sm focus-visible:outline-ring">{str(record.text_content)}</pre>:<span className="text-muted-foreground">{image?'暂无关联文字。':record.content_type==='text'?'暂无留存文本。':'未留存可预览内容，请下载实际留存文件核对。'}</span>},
   ]}/>
  </section>
  <details className="min-w-0 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium focus-visible:outline-ring">业务关联与留存信息</summary>
   <Fields items={[["记录来源",recordSource(record)],["内容ID",<Identifier id={record.id}/>],["内容名称",record.content_name],["名称来源",record.content_name_source==='related_image_text'?'同账号关联作品、会话或角色文字':record.content_name_source==='content_first_line'?'留存内容首个可读行摘要（去除标签，非原始名称）':null],["附件ID",record.attachment_id?<Identifier id={record.attachment_id}/>:"未关联"],["附件类型",record.attachment_mime_type],["附件大小",typeof record.attachment_bytes==='number'?`${record.attachment_bytes.toLocaleString()} 字节`:null],["用户生成关键词",generationValue(record.input_summary)],["备案状态",<FilingStatus status={record.filing_status} className="text-sm"/>],["用户ID",<Identifier id={record.user_id}/>],["租户",record.tenant_id],["主体名称",generationValue(record.producer_name)],["模型标识",generationValue(record.model)],["任务ID",record.task_id?<Identifier id={record.task_id}/>:generationValue(null)],["请求编号",generationValue(record.request_id)],["步骤",generationValue(record.step_name)],...(image?[["会话编号",record.conversation_id||'未关联'],["关联作品",associated('work')],["关联会话",associated('conversation')],["关联发布",associated('publication')]] as [string,unknown][]:[["会话编号",record.conversation_id||'未关联']] as [string,unknown][]),["主体配置",existingImage?'图片素材（非生成声明）':historical?'历史记录未留存标识':['configured','local_image_example'].includes(str(record.configuration_status))?'已配置':'生成主体待配置'],["文件名",record.file_name],[image?"素材 SHA-256":"原文 SHA-256",image?record.asset_sha256||'素材字节暂不可读取':record.sha256],[image?"素材 SHA1":"原文 SHA1",image?record.asset_sha1||'素材字节暂不可读取':record.content_sha1||'未留存原文件字节，无法补算'],...(image&&typeof record.asset_bytes==='number'?[["摘要对应字节",`${record.asset_bytes.toLocaleString()} 字节（当前素材文件）`]] as [string,unknown][]:[]),[image?"素材 URL":"输出 URL",record.asset_display_url?str(record.asset_display_url):image?record.asset_storage_path||record.file_name||'未留存':record.output_url?<a className="text-primary underline" href={str(record.output_url)} target="_blank" rel="noreferrer">{str(record.output_url)}</a>:'未留存'],["预览 URL",record.preview_display_url?<span>{str(record.preview_display_url)} {previewUrl&&<a className="text-primary underline" href={previewUrl} target="_blank" rel="noreferrer">查看大图</a>}</span>:previewUrl?<a className="text-primary underline" href={previewUrl} target="_blank" rel="noreferrer">{image?'查看大图':previewUrl}</a>:'未提供']]}/>
  </details>
 </div>;
}
