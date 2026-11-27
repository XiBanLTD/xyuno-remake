import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";
import { SelectControl } from "../select-control";
import { Field, Table } from "./views";
import { time } from "./model";

export type ModelClient = { request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> };
export type ModelConnection = { id:string; name:string; json_url:string; file_url:string; timeout_ms:number; revision:number; enabled:boolean; has_credential:boolean; updated_at:string };
export const modelsPath = "/prompts/model-connections";
export function ModelConnections({client, actor, creating, onClose}: {client:ModelClient; actor:string; creating:boolean; onClose:()=>void}) {
  const [items,setItems] = useState<ModelConnection[]>([]), [error,setError] = useState(""), [loading,setLoading] = useState(false), [tick,setTick] = useState(0);
  const [editing,setEditing] = useState<ModelConnection>();
  useEffect(() => {
    const ctl = new AbortController(); setLoading(true);
    void client.request<{items:ModelConnection[]}>(modelsPath,undefined,ctl.signal).then(data => {if(!ctl.signal.aborted){setItems(data.items);setError("");}}).catch((e:Error) => {if(!ctl.signal.aborted)setError(e.message);}).finally(() => {if(!ctl.signal.aborted)setLoading(false);});
    return () => ctl.abort();
  },[client,tick]);
  return <section className="grid gap-3 rounded-xl border bg-card p-3 sm:p-5" aria-label="Model 服务"><div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">Model 服务</h2><p className="text-sm text-muted-foreground">向 Model 主动 POST 已发布的 Prompt；JSON 与文件分别配置接收地址。</p></div><Button variant="outline" disabled={loading} onClick={()=>setTick(n=>n+1)}>刷新 Model</Button></div>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}<Table headers={["服务名称","JSON 接收地址","文件接收地址","状态","更新时间","操作"]} rows={items.map(item=>[item.name,item.json_url||"未配置",item.file_url||"未配置",item.enabled?"已启用":"已停用",time(item.updated_at),<Button variant="link" size="sm" onClick={()=>setEditing(item)}>编辑 Model</Button>])} empty={loading?"正在读取 Model 服务…":"尚未添加 Model 服务"}/>{(creating||editing)&&<ModelEditor key={editing?.id??"new"} client={client} actor={actor} initial={editing} onClose={()=>{setEditing(undefined);onClose();}} onSaved={()=>{setEditing(undefined);onClose();setTick(n=>n+1);}}/>}</section>;
}
function ModelEditor({client,actor,initial,onClose,onSaved}: {client:ModelClient;actor:string;initial?:ModelConnection;onClose:()=>void;onSaved:()=>void}) {
  const baseline={name:initial?.name??"",json_url:initial?.json_url??"",file_url:initial?.file_url??"",timeout_ms:initial?.timeout_ms??30000,enabled:initial?.enabled??true};
  const [value,setValue]=useState(baseline),[credential,setCredential]=useState("");
  const storageKey="model-configuration:"+actor+":"+(initial?.id??"new");
  const [pending,setPending]=useState<Record<string,unknown>|null>(()=>JSON.parse(sessionStorage.getItem(storageKey)??"null"));
  const [busy,setBusy]=useState(false),[error,setError]=useState(""); const lock=useRef(false);
  const dirty=JSON.stringify(value)!==JSON.stringify(baseline)||!!credential;
  async function save() {
    if(lock.current||pending)return;
    if(!initial&&!credential.trim()){setError("请填写接收端 Bearer 凭据。");return;}
    if(!value.name.trim()||(!value.json_url.trim()||!value.file_url.trim())){setError("填写服务名称，以及两种接收地址。");return;}
    for(const address of [value.json_url,value.file_url].filter(Boolean)){try{const url=new URL(address);if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error();}catch{setError("接收地址应为完整的 HTTP(S) URL，且不包含用户名密码。");return;}}
    if(value.timeout_ms<1000||value.timeout_ms>120000){setError("超时应为 1000–120000 毫秒。");return;}
    const body={...value,name:value.name.trim(),json_url:value.json_url.trim(),file_url:value.file_url.trim(),operation_id:crypto.randomUUID(),...(initial?{revision:initial.revision}:{}),...(credential?{bearer_token:credential}:{})};
    // Persist identity, never the credential. An ambiguous write is resolved by reading its original operation.
    try{sessionStorage.setItem(storageKey,JSON.stringify({operation_id:body.operation_id}));}catch{setError("无法保存请求编号，请允许会话存储后再保存。");return;}setPending({operation_id:body.operation_id});lock.current=true;setBusy(true);setError("");
    try{await client.request(modelsPath+(initial?"/"+encodeURIComponent(initial.id):""),body);sessionStorage.removeItem(storageKey);setPending(null);onSaved();}
    catch(e){setError((e as Error).message);if(!(e as {uncertain?:boolean}).uncertain||(e as {code?:string}).code==="credential_unavailable"){sessionStorage.removeItem(storageKey);setPending(null);}}
    finally{lock.current=false;setBusy(false);}
  }
  async function lookup(){setBusy(true);try{await client.request(modelsPath+"/requests/"+encodeURIComponent(String(pending?.operation_id)));sessionStorage.removeItem(storageKey);setPending(null);onSaved();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <GuardedDialog wide title={initial?"编辑 Model 服务":"添加 Model 服务"} dirty={dirty} busy={busy||!!pending} onClose={onClose} footer={<Button disabled={busy||!!pending||(!dirty&&!!initial)} onClick={()=>void save()}>保存 Model 配置</Button>}><p className="text-sm text-muted-foreground">两种发送方式可同时配置。保存配置不会向接收端发送请求；请在提示词已发布版本中发起发送。</p><fieldset disabled={busy||!!pending} className="grid gap-4"><Field title="服务名称"><Input value={value.name} onChange={e=>setValue({...value,name:e.target.value})}/></Field><Field title="POST JSON 地址"><Input value={value.json_url} placeholder="https://model.example/prompt/json" onChange={e=>setValue({...value,json_url:e.target.value})}/></Field><Field title="POST 文件地址"><Input value={value.file_url} placeholder="https://model.example/prompt/file" onChange={e=>setValue({...value,file_url:e.target.value})}/></Field><Field title="Bearer 凭据"><Input type="password" autoComplete="new-password" value={credential} placeholder={initial?.has_credential?"已配置；留空保留":"必填：接收端 Bearer 凭据"} onChange={e=>setCredential(e.target.value)}/></Field><Field title="超时（毫秒）"><Input type="number" min={1000} max={120000} value={value.timeout_ms} onChange={e=>setValue({...value,timeout_ms:Number(e.target.value)})}/></Field>{initial&&<Field title="启用状态"><SelectControl value={String(value.enabled)} onValueChange={next=>setValue({...value,enabled:next==="true"})}><option value="true">已启用</option><option value="false">已停用</option></SelectControl></Field>}</fieldset>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{pending&&<div className="grid gap-2 text-sm"><p>配置保存结果待确认。请求编号：{String(pending.operation_id)}</p><Button variant="outline" disabled={busy} onClick={()=>void lookup()}>查看原保存结果</Button></div>}</GuardedDialog>;
}
