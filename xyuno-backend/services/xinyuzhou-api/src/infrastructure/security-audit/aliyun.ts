import {createHmac,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {request as httpsRequest} from 'node:https';
import {BusinessError} from '../../business/rules.js';
import type {ScanReader,ScanPage} from '../../business/ports/security-audit.js';
const percent=(value:string)=>encodeURIComponent(value).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
const chineseDate=(iso:string)=>new Date(Date.parse(iso)+8*3600000).toISOString().slice(0,19).replace('T',' ');
type ScanRequest=(url:string,init:RequestInit)=>Promise<Response>;
// Use the Node HTTPS transport consistently in both Bun services and Node tools.
// Keep TLS validation, the explicit deadline and provider response checks intact.
const requestScan:ScanRequest=(url,init)=>new Promise((resolve,reject)=>{
 const body=String(init.body??'');
 const request=httpsRequest(url,{method:init.method,headers:{...Object.fromEntries(new Headers(init.headers)),'content-length':String(Buffer.byteLength(body))},signal:init.signal??undefined},response=>{
  const chunks:Buffer[]=[];
  response.on('data',(chunk:Buffer)=>chunks.push(chunk));
  response.on('error',reject);
  response.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:response.statusCode??502})));
 });
 request.on('error',reject);
 request.end(body);
});
/** Existing env / private file convention; never returns or logs credential values. */
export class AliyunScanReader implements ScanReader {
 constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly request:ScanRequest=requestScan){}
 private value(name:string){return this.env[name]??(this.env[name+'_FILE']?readFileSync(this.env[name+'_FILE']!,'utf8').trim():'');}
 configured(){return !!(this.value('ALIBABA_CLOUD_ACCESS_KEY_ID')&&this.value('ALIBABA_CLOUD_ACCESS_KEY_SECRET'));}
 async read(input:{start:string;end:string;page:number;page_size:number}):Promise<ScanPage>{
  const access=this.value('ALIBABA_CLOUD_ACCESS_KEY_ID'),secret=this.value('ALIBABA_CLOUD_ACCESS_KEY_SECRET'),token=this.value('ALIBABA_CLOUD_SECURITY_TOKEN');
  if(!access||!secret)throw new BusinessError('unavailable','credentials_required','服务端尚未配置阿里云只读凭据。');
  const params:Record<string,string>={Action:'GetScanResult',Version:'2022-09-26',Format:'JSON',RegionId:'cn-shanghai',AccessKeyId:access,SignatureMethod:'HMAC-SHA1',SignatureVersion:'1.0',SignatureNonce:randomUUID(),Timestamp:new Date().toISOString().replace(/\.\d{3}Z$/,'Z'),ResourceType:'multiModal',StartDate:chineseDate(input.start),EndDate:chineseDate(input.end),PageSize:String(input.page_size),CurrentPage:String(input.page),Sort:JSON.stringify({RequestTime:'asc'}),...(token?{SecurityToken:token}:{})};
  const canonical=Object.keys(params).sort().map(key=>percent(key)+'='+percent(params[key])).join('&');
  const signature=createHmac('sha1',secret+'&').update('POST&%2F&'+percent(canonical)).digest('base64');
  let response:Response,result:Record<string,unknown>;
  try{response=await this.request('https://green-cip.cn-shanghai.aliyuncs.com/?RegionId=cn-shanghai',{method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:canonical.split('&').filter(pair=>!pair.startsWith('RegionId=')).join('&')+'&Signature='+percent(signature),signal:AbortSignal.timeout(20000)});result=await response.json() as Record<string,unknown>;}catch{throw new BusinessError('upstream','scan_query_unavailable','无法读取阿里云历史结果，请检查网络与只读授权。');}
  if(!response.ok||result.Success!==true||Number(result.Code)!==200){const code=typeof result.Code==='string'&&/^[\w.]+$/.test(result.Code)?result.Code:String(Number(result.Code)||response.status);throw new BusinessError('upstream','scan_query_rejected','阿里云历史查询未成功（'+code+'），请检查 GetScanResult 授权。');}
  const data=result.Data as Record<string,unknown>|undefined;
  if(!data||!Array.isArray(data.Items)||!Number.isSafeInteger(Number(data.TotalCount))||Number(data.TotalCount)<0||data.Items.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw new BusinessError('upstream','invalid_scan_response','阿里云历史查询返回格式无效，未推进同步水位。');
  return {provider_identity:{provider:'aliyun_green',region:'cn-shanghai'},items:data.Items,total:Number(data.TotalCount),query_request_id:typeof result.RequestId==='string'?result.RequestId:null};
 }
}
