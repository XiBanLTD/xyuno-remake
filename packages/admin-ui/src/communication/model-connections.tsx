import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Checkbox } from "@/components/ui/checkbox";
import { GuardedDialog } from "@/components/shared/dialog";
import { SelectControl } from "../select-control";
import { Field } from "./views";

export type ModelClient = { request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> };
export type ModelConnection = { id:string; name:string; prompt_ids?:string[]; revision:number; enabled:boolean; has_credential:boolean; updated_at:string; legacy?:boolean; json_url?:string; file_url?:string };
export type ReadablePrompt = {id:string;name:string;versions:number[]};
export const modelsPath = "/prompts/model-callers";
export function ModelConnections({client, actor, creating, onClose}: {client:ModelClient; actor:string; creating:boolean; onClose:()=>void}) {
  return creating ? <ModelEditor client={client} actor={actor} onClose={onClose} onSaved={onClose}/> : null;
}
export function ModelEditor({client,actor,initial,onClose,onSaved}: {client:ModelClient;actor:string;initial?:ModelConnection;onClose:()=>void;onSaved:()=>void}) {
  const baseline={name:initial?.name??"",prompt_ids:[...(initial?.prompt_ids??[])].sort(),enabled:initial?.enabled??true};
  const [value,setValue]=useState(baseline);
  const storageKey="model-caller-configuration:"+actor+":"+(initial?.id??"new");
  const [pending,setPending]=useState<{operation_id:string}|null>(()=>JSON.parse(sessionStorage.getItem(storageKey)??"null"));
  const [busy,setBusy]=useState(false),[error,setError]=useState(""); const lock=useRef(false);
  const [prompts,setPrompts]=useState<ReadablePrompt[]>([]),[loading,setLoading]=useState(true);
  const [issued,setIssued]=useState<(ModelConnection & {token?:string})|null>(null);
  const dirty=JSON.stringify({...value,name:value.name.trim(),prompt_ids:[...value.prompt_ids].sort()})!==JSON.stringify(baseline);
  useEffect(()=>{if(initial?.legacy)return;const ctl=new AbortController();void client.request<{items:ReadablePrompt[]}>(modelsPath+"/prompts",undefined,ctl.signal).then(data=>{if(!ctl.signal.aborted)setPrompts(data.items);}).catch((e:Error)=>{if(!ctl.signal.aborted)setError(e.message);}).finally(()=>{if(!ctl.signal.aborted)setLoading(false);});return()=>ctl.abort();},[client,initial?.legacy]);
  async function save(rotate=false) {
    if(lock.current||pending)return;
    if(!rotate&&(!value.name.trim()||value.name.trim().length>100||!value.prompt_ids.length)){setError("请填写 1–100 字的调用方名称，并至少允许读取一个已发布的 Prompt。");return;}
    const operation_id=crypto.randomUUID();
    const body=rotate?{operation_id,revision:initial!.revision}:{...value,name:value.name.trim(),operation_id,...(initial?{revision:initial.revision}:{})};
    // Only the operation identity is durable; plaintext credentials never enter browser storage.
    try{sessionStorage.setItem(storageKey,JSON.stringify({operation_id}));}catch{setError("无法保存请求编号，请允许会话存储后再保存。");return;}
    setPending({operation_id});lock.current=true;setBusy(true);setError("");
    try{
      const result=await client.request<ModelConnection & {token?:string}>(modelsPath+(initial?"/"+encodeURIComponent(initial.id)+(rotate?"/rotate":""):""),body);
      sessionStorage.removeItem(storageKey);setPending(null);
      if(!initial||rotate)setIssued(result);else onSaved();
    }catch(e){setError((e as Error).message);if(!(e as {uncertain?:boolean}).uncertain||(e as {code?:string}).code==="credential_unavailable"){sessionStorage.removeItem(storageKey);setPending(null);}}
    finally{lock.current=false;setBusy(false);}
  }
  async function lookup(){if(lock.current||!pending)return;lock.current=true;setBusy(true);setError("");try{const result=await client.request<ModelConnection>(modelsPath+"/requests/"+encodeURIComponent(pending.operation_id));sessionStorage.removeItem(storageKey);setPending(null);setIssued(result);}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  async function copy(text:string){try{await navigator.clipboard.writeText(text);}catch{setError("未能复制，请选中文本后手动复制。");}}
  if(initial?.legacy)return <GuardedDialog wide scrollBody title="历史 Model 出站配置" onClose={onClose}><p className="text-sm text-muted-foreground">此配置仅保留历史信息，原出站凭据不具备第三方读取 Prompt 的权限。请添加新的 Model 调用方并明确授权。</p><dl className="dialog-fields"><div><dt>服务名称</dt><dd>{initial.name}</dd></div><div><dt>原 JSON 地址</dt><dd className="break-all">{initial.json_url}</dd></div><div><dt>原文件地址</dt><dd className="break-all">{initial.file_url}</dd></div></dl></GuardedDialog>;
  if(issued)return <GuardedDialog wide scrollBody title={issued.token?"保存 Model 调用方凭据":"调用方保存结果已确认"} onClose={onSaved} footer={<Button onClick={onSaved}>{issued.token?"我已保存凭据":"完成"}</Button>}><p className="text-sm">{issued.token?"以下 Bearer 凭据仅显示这一次，请交给该调用方妥善保存。关闭后无法重新读取；再次需要新凭据时请明确轮换。":"原操作已完成，凭据不会再次返回。若没有保留原凭据，请重新打开该调用方并明确轮换；不会自动生成新凭据。"}</p>{issued.token&&<Field title="调用方 Bearer"><div className="grid gap-2"><Input aria-label="一次性调用方 Bearer" value={issued.token} readOnly autoComplete="off"/><Button variant="outline" onClick={()=>void copy(issued.token!)}>复制调用方凭据</Button></div></Field>}<CallerReadInstructions prompts={prompts.filter(p=>issued.prompt_ids?.includes(p.id))}/>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}</GuardedDialog>;
  const selected=prompts.filter(prompt=>value.prompt_ids.includes(prompt.id));
  const unavailable=value.prompt_ids.filter(id=>!prompts.some(prompt=>prompt.id===id));
  return <GuardedDialog wide scrollBody title={initial?"编辑 Model 调用方":"添加 Model 调用方"}
    description={initial?"管理调用方名称、读取权限与启用状态。":"配置调用方名称与 Prompt 读取权限。创建后生成独立调用凭据。"}
    dirty={dirty} busy={busy||!!pending} onClose={onClose}
    footer={<>{initial&&<Button variant="outline" disabled={busy||!!pending||dirty} onClick={()=>void save(true)}>轮换调用方凭据</Button>}<Button disabled={busy||!!pending||loading||(!dirty&&!!initial)} onClick={()=>void save()}>{busy?"正在处理…":"保存调用方配置"}</Button></>}>
    <fieldset disabled={busy||!!pending} className="grid min-w-0 gap-5">
      <Field title="调用方名称"><Input maxLength={100} placeholder="例如：智能客服" value={value.name} onChange={e=>setValue({...value,name:e.target.value})}/></Field>
      <div className="admin-form-field" role="group" aria-labelledby="model-caller-prompts-label">
        <div><p id="model-caller-prompts-label" className="font-medium">允许读取的 Prompt</p><p className="mt-1 text-xs text-muted-foreground">仅可读取已勾选的方案</p></div>
        <div className="admin-form-control grid gap-2">
          <div className="grid max-h-48 gap-3 overflow-auto rounded-md border p-3">
            {loading?<p className="text-sm text-muted-foreground">正在读取已发布方案…</p>:!prompts.length&&<p className="text-sm text-muted-foreground">尚无可授权的已发布平台方案。</p>}
            {prompts.map(prompt=><label key={prompt.id} className="flex items-start gap-2 text-sm"><Checkbox checked={value.prompt_ids.includes(prompt.id)} onCheckedChange={checked=>setValue({...value,prompt_ids:checked===true?[...value.prompt_ids,prompt.id]:value.prompt_ids.filter(id=>id!==prompt.id)})}/><span className="min-w-0 break-words">{prompt.name}<span className="block text-xs text-muted-foreground">已发布版本：{prompt.versions.map(version=>"v"+version).join("、")}</span></span></label>)}
            {unavailable.map(id=><label key={id} className="flex items-start gap-2 text-sm"><Checkbox checked onCheckedChange={()=>setValue({...value,prompt_ids:value.prompt_ids.filter(value=>value!==id)})}/><span className="min-w-0 break-words">已不可读取的方案（{id}）</span></label>)}
          </div>
          <p className="text-xs text-muted-foreground">已选择 {value.prompt_ids.length} 个方案</p>
        </div>
      </div>
      <Field title="启用状态"><SelectControl value={String(value.enabled)} onValueChange={next=>setValue({...value,enabled:next==="true"})}><option value="true">已启用</option><option value="false">已停用</option></SelectControl></Field>
    </fieldset>
    {initial&&<p className="text-xs text-muted-foreground">当前凭据不会回显；轮换后旧凭据立即失效。修改配置后请先保存，再按需要轮换。</p>}
    <CallerReadInstructions prompts={selected}/>
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    {pending&&<div className="grid gap-2 text-sm"><p className="break-all">调用方保存结果待确认。请求编号：{pending.operation_id}</p><Button variant="outline" disabled={busy} onClick={()=>void lookup()}>查看原保存结果</Button></div>}
  </GuardedDialog>;
}
export function CallerReadInstructions({prompts}: {prompts:ReadablePrompt[]}) {
  const [selected,setSelected]=useState("");
  const [expanded,setExpanded]=useState(false);
  const prompt=prompts.find(item=>item.id===selected)??prompts[0];
  const version=prompt?.versions.length?Math.max(...prompt.versions):undefined;
  const path=prompt&&version?`/integrations/v1/prompts/${encodeURIComponent(prompt.id)}/versions/${version}`:"/integrations/v1/prompts/{prompt_id}/versions/{version}";
  const origin=window.location.origin;
  return <Collapsible open={expanded} onOpenChange={setExpanded} className="min-w-0 rounded-md border text-sm"><CollapsibleTrigger asChild><button type="button" className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"><span><span className="block font-medium">接入说明</span><span className="mt-1 block text-xs text-muted-foreground">查看读取接口与 curl 示例</span></span><span className="shrink-0 text-xs text-muted-foreground">{expanded?"收起":"展开"}</span></button></CollapsibleTrigger><CollapsibleContent><section className="grid min-w-0 gap-3 border-t p-3" aria-label="第三方读取接口"><p className="text-xs text-muted-foreground">仅提供已发布的模板内容；填值由调用方完成。Markdown / XML 使用 format 参数选择。</p>{prompts.length>1&&<Field title="调用示例方案"><SelectControl aria-label="调用示例方案" value={prompt?.id??""} onValueChange={setSelected}>{prompts.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</SelectControl></Field>}<dl className="dialog-fields"><div><dt>JSON</dt><dd className="break-all">GET {origin+path}?format=markdown</dd></div><div><dt>文件</dt><dd className="break-all">GET {origin+path}/file?format=xml</dd></div></dl><pre tabIndex={0} aria-label="第三方读取调用示例" className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 p-3 text-xs">{`curl --fail '${origin+path}?format=markdown' \\\n  -H 'Authorization: Bearer <调用方凭据>'\n\ncurl --fail '${origin+path}/file?format=xml' \\\n  -H 'Authorization: Bearer <调用方凭据>' --output prompt.xml`}</pre></section></CollapsibleContent></Collapsible>;
}
