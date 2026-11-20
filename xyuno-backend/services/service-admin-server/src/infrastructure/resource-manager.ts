import {parsePythonJson} from '../business/synchronization/values.js';
import { createHmac, randomUUID } from 'node:crypto';
import { pythonJson, object, UpstreamManagementError } from '../business/synchronization/values.js';
import type { ResourceManager,ObjectValue } from '../ports/synchronization.js';
export class HttpResourceManager implements ResourceManager {
 private busy=0;private waiting:(()=>void)[]=[];
 constructor(private readonly appId:string,private readonly appKey:string,private readonly base='https://eagent.edu-aliyun.com/gw/h/open/api/v1',private readonly timeout=20000,private readonly request:typeof fetch=fetch) {if(!appId||!appKey)throw Error('Enterprise app_id and app_key are required');}
 async post(path:string,data:ObjectValue,write=false):Promise<ObjectValue>{
  if(this.busy>=4)await new Promise<void>(r=>this.waiting.push(r));this.busy++;
  try {
   const finite=(value:unknown):void=>{if(typeof value==='number'||value instanceof Number){if(!Number.isFinite(Number(value)))throw new TypeError('Out of range float values are not JSON compliant');}else if(Array.isArray(value))value.forEach(finite);else if(object(value))Object.values(value).forEach(finite);};finite(data);
   const timestamp=String(Date.now()),unique_id=randomUUID();
   const signature=createHmac('sha256',this.appKey).update(pythonJson({app_id:this.appId,data,timestamp,unique_id},true,false,true)).digest('base64');
   let response:Response,raw:string;
   try{response=await this.request(this.base.replace(/\/$/,'')+path,{method:'POST',headers:{app_id:this.appId,unique_id,timestamp,signature,'Content-Type':'application/json;charset=UTF-8'},body:pythonJson(data,true,false,true),signal:AbortSignal.timeout(this.timeout),redirect:'follow'});raw=new TextDecoder('utf-8',{fatal:true}).decode(await response.arrayBuffer());}catch{throw new UpstreamManagementError(write);}
   let result:unknown;try{result=parsePythonJson(raw);}catch{throw new UpstreamManagementError(write);}
   if(!object(result))throw new UpstreamManagementError(write);
   const success=result.success===true,code=String(result.code||''),id=typeof result.request_id==='string'?result.request_id:null;
   if(!success||!response.ok)throw new UpstreamManagementError(write&&(success||response.status>=500),code||null,id,typeof(result.err_msg||result.readable_err_msg)==='string'?(result.err_msg||result.readable_err_msg):'Lingxin management API rejected the request');
   if(code&&code!=='20000001')throw new UpstreamManagementError(write,code,id);
   return result;
  }finally{this.busy--;this.waiting.shift()?.();}
 }
}
