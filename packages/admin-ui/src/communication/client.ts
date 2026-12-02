import { ReadSnapshots, invalidateReadSnapshots, readSnapshotGeneration } from "../read-snapshots"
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
  if(write)invalidateReadSnapshots()
  let response:Response
  try{response=await fetch(this.base+path,{method,headers:{...(this.token?{Authorization:`Bearer ${this.token}`}:{}),...(options.idempotency?{'Idempotency-Key':options.idempotency}:{}),...(body===undefined?{}:{'Content-Type':body instanceof Blob?'application/octet-stream':'application/json'})},body:body===undefined?undefined:body instanceof Blob?body:JSON.stringify(body),cache:'no-store',signal})}
  catch(e){if(write)invalidateReadSnapshots();if(signal?.aborted&&!write)throw e;throw new ApiError(!write?'无法连接管理服务，请检查服务状态。':'未收到管理服务响应。',0,write)}
  if(write)invalidateReadSnapshots()
  if(response.status===401 && options.invalidateOnUnauthorized!==false)this.unauthorized()
  if(response.ok&&(options.format==='audio'||options.format==='blob'))return await response.blob() as T
  if(response.ok&&options.format==='html')return await response.text() as T
  let data:RecordValue
  try{data=await response.json()}catch{throw new ApiError('管理服务返回了无法识别的响应。',response.status,write)}
  if(!response.ok){const error=data.error as RecordValue|undefined;throw new ApiError(String(error?.message||data.message||`请求失败（${response.status}）`),response.status,write&&response.status>=500&&!(response.status===503&&error?.message==='此管理接口尚未迁移，请继续使用原管理服务。'))}
  if(this.base==='/control-api'&&Object.hasOwn(data,'code')&&Object.hasOwn(data,'data')){
   if(data.code!=='ok'&&data.code!==0)throw new ApiError(String(data.message||'管理请求被拒绝。'),response.status)
   return data.data as T
  }
  return data as T
 }
}
export const display=(v:unknown):string=>v===undefined||v===null||v===''?'—':typeof v==='object'?JSON.stringify(v):String(v)
// Do not accidentally expose management tokens, decrypted SK or supplier credentials in general detail views.
export function redact(value:unknown):unknown {
 if(Array.isArray(value))return value.map(redact)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/(token|secret|password|api_key|license_key|credential|login_key|issued_login|issued_sk|encrypted|backup)/i.test(k)?'••••••••':redact(v)]))
 return value
}
