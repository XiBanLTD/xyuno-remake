import { useEffect,useState } from 'react';
import { Button } from '@/components/ui/button';
import { GuardedDialog } from '@/components/shared/dialog';
import { downloadPromptFile,isPromptResultUnknown,type PromptClient } from './api';
import { PromptPreview,type SampleValues } from './content-editor';
import { PromptSendDialog } from './send-dialog';
import { samePromptData } from './editor-model';
import type { PromptContent } from './editor-model';
export function PublishedPromptDialog({client,id,name,version,action,actor,onClose}:{client:PromptClient;id:string;name:string;version:number;action:'export'|'send';actor:string;onClose:()=>void}) {
  const [content,setContent]=useState<PromptContent|null>(null),[values,setValues]=useState<SampleValues>({}),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [options,setOptions]=useState<{format:'markdown'|'xml';mode:'template'|'filled'}>({format:'markdown',mode:'template'});
  const [baseline,setBaseline]=useState<object>({format:'markdown',mode:'template',values:{}});
  const submission={...options,values:Object.fromEntries(Object.entries(values).filter(([,scope])=>scope&&Object.keys(scope).length))};
  const dirty=!samePromptData(submission,baseline);
  const [sending,setSending]=useState<{format:'markdown'|'xml';mode:'template'|'filled'}|null>(null);
  useEffect(()=>{const ctl=new AbortController();void client.request<{content:PromptContent}>(`/prompts/${encodeURIComponent(id)}/versions/${version}`,undefined,ctl.signal).then(data=>{if(!ctl.signal.aborted)setContent(data.content);}).catch((e:Error)=>{if(!ctl.signal.aborted)setError(e.message);});return()=>ctl.abort();},[client,id,version]);
  async function download(format:'markdown'|'xml',mode:'template'|'filled') {setBusy(true);setError('');try{await downloadPromptFile(client,id,version,format,mode,values);setBaseline(submission);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  if(sending)return <PromptSendDialog client={client} actor={actor} promptId={id} version={version} {...sending} values={values} onClose={()=>setSending(null)}/>;
  return <GuardedDialog wide title={`${action==='export'?'导出':'发送'}「${name}」v${version}`} onClose={onClose} busy={busy} dirty={dirty}>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{content?<fieldset disabled={busy}><PromptPreview initialFormat={options.format} initialMode={options.mode} onOptionsChange={(format,mode)=>setOptions({format,mode})} content={content} values={values} onValues={setValues} published download={action==='export'?(format,mode)=>void download(format,mode):undefined} send={action==='send'?setSendingOptions:undefined}/></fieldset>:!error&&<p role="status">正在读取已发布版本…</p>}</GuardedDialog>;
  function setSendingOptions(format:'markdown'|'xml',mode:'template'|'filled'){setSending({format,mode});}
}
export function ArchivePromptDialog({client,prompt,onClose,onComplete}:{client:PromptClient;prompt:{id:string;name:string;revision:number;archived:boolean};onClose:()=>void;onComplete:()=>void}) {
  const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[error,setError]=useState('');
  async function submit(){setBusy(true);setError('');try{await client.request(`/prompts/${encodeURIComponent(prompt.id)}/${prompt.archived?'restore':'archive'}`,{revision:prompt.revision});onComplete();}catch(e){setError((e as Error).message);if(isPromptResultUnknown(e))setUnknown(true);}finally{setBusy(false);}}
  async function verify(){setBusy(true);setError('');try{const latest=await client.request<{archived:boolean}>(`/prompts/${encodeURIComponent(prompt.id)}`);if(latest.archived!==prompt.archived)onComplete();else setError('服务器状态尚未确认变更，请继续核实；不会自动重试。');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <GuardedDialog title={prompt.archived?'恢复方案':'删除方案'} onClose={onClose} busy={busy||unknown} footer={<Button disabled={busy||unknown} onClick={()=>void submit()}>{prompt.archived?'确认恢复':'确认删除'}</Button>}><p className="text-sm">{prompt.archived?`恢复「${prompt.name}」后可继续编辑。`:`删除会归档「${prompt.name}」，保留历史版本和操作记录，可在“已归档”列表中恢复。`}</p>{error&&<p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}{unknown&&<div className="mt-3 grid gap-2 text-sm"><p>操作结果未确认，核实前保留当前窗口。</p><Button variant="outline" disabled={busy} onClick={()=>void verify()}>核实操作结果</Button></div>}</GuardedDialog>;
}
