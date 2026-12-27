import { ReadSnapshots, readSnapshotGeneration } from "../read-snapshots"
import { readJson, sendRequest } from "../request-core"
import { uncertainRequestMessage } from "@xinyuzhou/admin-ui/admin"

export type RecordValue = Record<string, unknown>
export type Principal = {id:string;name:string;role:'superadmin'|'dealer'}
export type Bootstrap = {principal:Principal;client_url?:string;sn_count:number;voices:unknown[];settings:RecordValue}
export class ApiError extends Error {
 constructor(message:string,public status:number,public uncertain=false){super(uncertainRequestMessage(message, uncertain))}
}
export class AdminClient {
 private snapshots = new ReadSnapshots<unknown>()
 listSnapshot<T=RecordValue>(path:string):T|undefined { return this.snapshots.get(path) as T|undefined }
 async readList<T=RecordValue>(path:string,signal:AbortSignal):Promise<T> {
  const started=readSnapshotGeneration()
  try {
   const result=await this.request<T>(path,undefined,signal)
   if(!signal.aborted)this.snapshots.set(path,result,started)
   return result
  } catch(error) { if(!signal.aborted)this.snapshots.delete(path); throw error }
 }
 constructor(readonly base:string,private token:string,private unauthorized:()=>void=()=>{}){}
 async request<T=RecordValue>(path:string,body?:unknown,signal?:AbortSignal,options:{method?:'POST'|'PATCH'|'DELETE';invalidateOnUnauthorized?:boolean;idempotency?:string;format?:'audio'|'blob'|'html'}={}):Promise<T>{
  const method = options.method ?? (body === undefined ? "GET" : "POST")
  const write = method !== "GET"
  // 差异显式声明：无内置超时（signal 原样传入）、不设 credentials/redirect、仅 /control-api 解包信封、
  // 结果未知＝写请求且 5xx（已确认的「尚未迁移」503 除外）、401 通过回调通知而非事件。
  return sendRequest<undefined,undefined,T>({
   invalidatesReads:write,
   prepare:()=>({ctx:undefined,request:()=>({url:this.base+path,init:{method,headers:{...(this.token?{Authorization:`Bearer ${this.token}`}:{}),...(options.idempotency?{'Idempotency-Key':options.idempotency}:{}),...(body===undefined?{}:{'Content-Type':body instanceof Blob?'application/octet-stream':'application/json'})},body:body===undefined?undefined:body instanceof Blob?body:JSON.stringify(body),cache:'no-store',signal}})}),
   transportError:(_,e)=>{if(signal?.aborted&&!write)return e;return new ApiError(!write?'无法连接管理服务，请检查服务状态。':'未收到管理服务响应。',0,write)},
   unauthorized:()=>{if(options.invalidateOnUnauthorized!==false)this.unauthorized()},
   settle:async (_,response)=>{
    if(response.ok&&(options.format==='audio'||options.format==='blob'))return await response.blob() as T
    if(response.ok&&options.format==='html')return await response.text() as T
    const data=await readJson(response,()=>new ApiError('管理服务返回了无法识别的响应。',response.status,write)) as RecordValue
    if(!response.ok){const error=data.error as RecordValue|undefined;throw new ApiError(String(error?.message||data.message||`请求失败（${response.status}）`),response.status,write&&response.status>=500&&!(response.status===503&&error?.message==='此管理接口尚未迁移，请继续使用原管理服务。'))}
    if(this.base==='/control-api'&&Object.hasOwn(data,'code')&&Object.hasOwn(data,'data')){
     if(data.code!=='ok'&&data.code!==0)throw new ApiError(String(data.message||'管理请求被拒绝。'),response.status)
     return data.data as T
    }
    return data as T
   },
  })
 }
}
export const display=(v:unknown):string=>v===undefined||v===null||v===''?'—':typeof v==='object'?JSON.stringify(v):String(v)
// Do not accidentally expose management tokens, decrypted SK or supplier credentials in general detail views.
export function redact(value:unknown):unknown {
 if(Array.isArray(value))return value.map(redact)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/(token|secret|password|api_key|license_key|credential|login_key|issued_login|issued_sk|encrypted|backup)/i.test(k)?'••••••••':redact(v)]))
 return value
}
