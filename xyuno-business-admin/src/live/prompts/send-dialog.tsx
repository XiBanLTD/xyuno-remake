import { useEffect, useRef, useState } from 'react';
import { SelectControl } from '@xinyuzhou/admin-ui';
import { GuardedDialog } from '@/components/shared/dialog';
import { Button } from '@/components/ui/button';
import { type PromptClient, isPromptResultUnknown } from './api';
import type { SampleValues } from './content-editor';

type Destination = {id:string;name:string;enabled:boolean;json_url:string;file_url:string};
export type DeliveryResult = {id:string;status:string;error:string|null;operation_id:string|null;filename:string;delivery?:'json'|'file';target_server?:{name:string;address:string}|null};
export const deliveryStatus:Record<string,string> = {pending:'发送进行中',received:'接收端已确认接收',succeeded:'接收端已确认接收',failed:'发送失败',unknown:'接收结果未知'};
export function PromptSendDialog({client,actor,promptId,version,format,mode,values,onClose}: {client:PromptClient;actor:string;promptId:string;version:number;format:'markdown'|'xml';mode:'template'|'filled';values:SampleValues;onClose:()=>void}) {
  const [destinations,setDestinations]=useState<Destination[]>([]),[destination,setDestination]=useState(''),[delivery,setDelivery]=useState<'json'|'file'>('json');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[result,setResult]=useState<DeliveryResult|null>(null);
  const storageKey=`prompt-delivery:${actor}:${promptId}:${version}`;
  const [operation,setOperation]=useState<string|null>(()=>sessionStorage.getItem(storageKey)); const lock=useRef(false);
  const selected=destinations.find(item=>item.id===destination);
  useEffect(()=>{const ctl=new AbortController();void client.request<{items:Destination[]}>('/prompts/model-connections',undefined,ctl.signal).then(data=>{if(!ctl.signal.aborted)setDestinations(data.items.filter(item=>item.enabled));}).catch((e:Error)=>{if(!ctl.signal.aborted)setError(e.message);}).finally(()=>{if(!ctl.signal.aborted)setLoading(false);});return()=>ctl.abort();},[client]);
  const unresolved=!!operation&&(!result||['pending','unknown'].includes(result.status));
  function accept(record:DeliveryResult){setResult(record);if(!['pending','unknown'].includes(record.status)){sessionStorage.removeItem(storageKey);setOperation(null);}}
  async function send(){
    if(lock.current||operation||result||!selected)return;
    const operationId=crypto.randomUUID();
    try{sessionStorage.setItem(storageKey,operationId);}catch{setError('无法保存发送编号，请允许会话存储后再发送。');return;}
    lock.current=true;setOperation(operationId);setBusy(true);setError('');
    try{accept(await client.request<DeliveryResult>(`/prompts/${encodeURIComponent(promptId)}/versions/${version}/send`,{operation_id:operationId,destination_id:destination,delivery,format,mode,...(mode==='filled'?{values}:{})}));}
    catch(e){setError((e as Error).message);if(!isPromptResultUnknown(e)||(e as {code?:string}).code==='credential_unavailable'){sessionStorage.removeItem(storageKey);setOperation(null);}}
    finally{lock.current=false;setBusy(false);}
  }
  async function lookup(){if(lock.current||!operation)return;lock.current=true;setBusy(true);setError('');try{accept(await client.request<DeliveryResult>('/prompts/deliveries/'+encodeURIComponent(operation)));}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  return <GuardedDialog wide title={`发送 Prompt v${version}`} description="管理端主动 POST；接收端确认接收不代表模型已加载或应用。" dirty={!result&&(!!destination||delivery!=='json')} busy={busy||unresolved} onClose={onClose} footer={!result&&<Button disabled={busy||loading||!!operation||!selected||!(delivery==='json'?selected.json_url:selected.file_url)} onClick={()=>void send()}>确认发送</Button>}>
    <fieldset disabled={busy||!!operation||!!result} className="grid gap-4"><label className="admin-form-field"><span>Model 服务</span><SelectControl aria-label="发送目标 Model" value={destination} onValueChange={setDestination}><option value="">{loading?'正在读取…':'请选择 Model 服务'}</option>{destinations.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</SelectControl></label><label className="admin-form-field"><span>发送方式</span><SelectControl aria-label="发送方式" value={delivery} onValueChange={v=>setDelivery(v as typeof delivery)}><option value="json">POST JSON</option><option value="file">POST Prompt 文件</option></SelectControl></label><dl className="dialog-fields"><div><dt>输出格式</dt><dd>{format==='markdown'?'Markdown':'XML'}</dd></div><div><dt>渲染模式</dt><dd>{mode==='template'?'模板（保留变量）':'填值结果（使用当前示例变量）'}</dd></div><div><dt>接收地址</dt><dd className="break-all">{selected?(delivery==='json'?selected.json_url:selected.file_url):'请先选择 Model 服务'}</dd></div></dl></fieldset>
    {!loading&&!destinations.length&&<p role="status" className="text-sm">尚无可用 Model，请先到「系统配置 → 服务间通信」添加并启用 Model 服务。</p>}
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{result&&<div role="status" className="grid gap-2 rounded-md border p-3 text-sm"><p>{deliveryStatus[result.status]??result.status}</p>{result.error&&<p>{result.error}</p>}<p>文件：{result.filename}</p><p>记录编号：{result.id}</p></div>}
    {operation&&<div className="grid gap-2 text-sm"><p className="break-all">发送编号：{operation}。结果未确认时不会自动重试；查看原记录不会再次发送。</p><Button variant="outline" disabled={busy} onClick={()=>void lookup()}>查看原发送结果</Button></div>}
  </GuardedDialog>;
}
