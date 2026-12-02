import { Badge } from '@/components/ui/badge';
import { object, str, type Row } from '../../infra/api';
export function normalize(record:Row):Row {return {...record,produce_id:record.configuration_status==='historical_unmarked'?null:record.produce_id||record.id,user_id:record.user_id||record.account_id,text_content:record.text_content||record.content,sha256:record.sha256||record.content_hash,task_id:record.task_id||record.job_id,algorithm_name:record.algorithm_name,content_producer:record.content_producer||object(record.metadata).ContentProducer,explicit_label_status:record.explicit_label_status||'unknown',implicit_label_status:record.implicit_label_status||(object(record.metadata).ProduceID?'recorded':'missing')};}
export const types: Record<string,string> = {text:'文本',image:'图片',audio:'音频',video:'视频'};
export const value = (v:unknown) => v === null || v === undefined || v === '' ? '—' : str(v);
export const time = (v:unknown) => v ? new Date(str(v)).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '—';
const statusNames: Record<string,string> = {added:'已添加',embedded:'已嵌入',verified:'已验证',pending:'待验证',missing:'未添加',failed:'失败',not_applicable:'不适用',unknown:'未验证',recorded:'元数据已留存'};
const statusColors: Record<string,string> = {
  added: 'border-success/30 bg-success/10 text-success',
  embedded: 'border-success/30 bg-success/10 text-success',
  verified: 'border-success/30 bg-success/10 text-success',
  pending: 'border-info/30 bg-info/10 text-info',
  recorded: 'border-info/30 bg-info/10 text-info',
  missing: 'border-warning/30 bg-warning/10 text-warning',
  unknown: 'border-warning/30 bg-warning/10 text-warning',
  failed: 'border-destructive/30 bg-destructive/10 text-destructive',
};
export function LabelStatus({status}:{status:unknown}) { return <Badge variant="outline" className={statusColors[str(status)] || 'bg-muted text-muted-foreground'}>{statusNames[str(status)] || value(status)}</Badge>; }
export function Fields({items}:{items:[string,unknown][]}) {return <dl className="dialog-fields">{items.map(([label,v])=><div key={label}><dt>{label}</dt><dd className="break-all">{value(v)}</dd></div>)}</dl>;}
const coreMetadataFields = [
  ['内容属性', 'Label'],
  ['生成主体', 'ContentProducer'],
  ['生成内容编号', 'ProduceID'],
  ['内容摘要', 'ReservedCode1'],
] as const;
const extendedMetadataFields = [
  ['传播主体', 'ContentPropagator'],
  ['传播内容编号', 'PropagateID'],
  ['传播扩展信息', 'ReservedCode2'],
] as const;
function MetadataFields({metadata, extended = false}:{metadata:Row;extended?:boolean}) {
  return <dl className="grid text-sm">{(extended ? extendedMetadataFields : coreMetadataFields).map(([label,key]) =>
    <div key={key} className="grid min-w-0 gap-1 border-b py-2 last:border-0 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}<span className="block text-xs">{key === 'ReservedCode1' ? 'ReservedCode1 · SHA-256' : key}</span></dt>
      <dd className="min-w-0 whitespace-pre-wrap break-all font-mono text-xs leading-5">{!Object.hasOwn(metadata,key) ? '未留存' : metadata[key] === '' ? '空值（键已留存）' : key === 'Label' && str(metadata[key]) === '1' ? '1（AI 生成内容）' : value(metadata[key])}</dd>
    </div>
  )}</dl>;
}
export function RecordBody({record}:{record:Row}) {
  record=normalize(record);
  const metadata=object(record.metadata);
  const historical=record.configuration_status==='historical_unmarked';
  return <div className="grid min-w-0 gap-4">
    <section aria-label="核心溯源标识" className="grid min-w-0 gap-2 rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">核心溯源标识</h3><LabelStatus status={record.implicit_label_status}/></div>
      {historical&&<p className="text-sm text-muted-foreground">历史记录未留存标识：仅保留原始最终回答及原文摘要，以下协议标识未留存。</p>}
      <MetadataFields metadata={metadata}/>
    </section>
    <section aria-label="生成信息" className="grid gap-2">
      <Fields items={[["内容类型",types[str(record.content_type)]||record.content_type],["算法名称",record.algorithm_name||'未配置'],["生成时间",time(record.created_at)]]}/>
      <div className="flex flex-wrap gap-3 text-sm"><span>显式标识：<LabelStatus status={record.explicit_label_status}/></span></div>
    </section>
    <section className="grid min-w-0 gap-2"><h3 className="text-sm font-medium">内容与预览</h3>{record.text_content ? <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 text-sm">{str(record.text_content)}</pre>:<p className="text-sm text-muted-foreground">{record.content_type==='text'?'暂无留存文本。':'未留存可预览内容，请下载实际留存文件核对。'}</p>}</section>
    <details className="min-w-0 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium focus-visible:outline-ring">扩展溯源字段（其余三键）</summary><MetadataFields metadata={metadata} extended/></details>
    <details className="min-w-0 rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium focus-visible:outline-ring">业务关联与留存信息</summary>
      <Fields items={[["记录来源",record.source||'实时生成留存'],["记录编号",record.id],["内容名称",record.content_name],["用户",record.user_id],["租户",record.tenant_id],["主体名称",record.producer_name],["模型标识",record.model],["任务编号",record.task_id],["请求编号",record.request_id],["步骤",record.step_name],["会话编号",record.conversation_id],["主体配置",historical?'历史记录未留存标识':record.configuration_status==='configured'?'已配置':'生成主体待配置'],["文件名",record.file_name],["原文 SHA-256",record.sha256]]}/>
    </details>
  </div>;
}
