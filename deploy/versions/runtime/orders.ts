import {createServer} from 'node:http';
import {createV0Creators} from '../vendor/xinyuzhou-api/src/runtime/v0-creators.ts';
import {asHttpFailure} from '../vendor/xinyuzhou-api/src/api/failures.ts';
import {BusinessError} from '../vendor/xinyuzhou-api/src/api/errors.ts';
const targetId=process.env.RELEASE_TARGET_ID!;
const runtime=createV0Creators({postgres:process.env.BUSINESS_ADMIN_DATABASE_URL!,targetId,origin:process.env.V0_LEGACY_API!,management:process.env.V0_LEGACY_AUTH!,archiveMode:'preprovisioned'});
await runtime.ready;
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 try {
  const url=new URL(req.url!,'http://orders:8188');
  if(url.pathname==='/healthz'||url.pathname==='/readyz'){res.end(JSON.stringify({ready:true,target_id:targetId}));return;}
  if(req.headers.origin&&req.headers.origin!==process.env.RELEASE_PUBLIC_ORIGIN)throw new BusinessError(403,'origin_not_allowed','拒绝跨站工单写入。');
  let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1024*1024)throw new BusinessError(413,'body_too_large','请求内容过大。');}
  let body:unknown={};if(raw){try{body=JSON.parse(raw);}catch{throw new BusinessError(400,'invalid_json','请求内容无效。');}}
  res.end(JSON.stringify(await runtime.handle({operatorAuthorization:req.headers.authorization,method:req.method!,path:url.pathname,url,body,requestId:req.headers['idempotency-key']})));
 }catch(error){const failure=asHttpFailure(error);res.statusCode=failure instanceof BusinessError?failure.status:500;res.end(JSON.stringify({error:failure instanceof BusinessError?{code:failure.code,message:failure.message}:{code:'internal_error',message:'工单服务暂时无法处理请求。'}}));if(!(failure instanceof BusinessError))console.error('Work order request failed');}
});
server.listen(8188,'0.0.0.0');
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>server.close(()=>{void runtime.close();}));
