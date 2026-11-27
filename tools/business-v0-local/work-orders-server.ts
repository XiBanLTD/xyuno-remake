import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';
import {createV0Creators} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/v0-creators.ts';
import {asHttpFailure} from '../../xyuno-backend/services/xinyuzhou-api/src/api/failures.ts';
import {BusinessError} from '../../xyuno-backend/services/xinyuzhou-api/src/api/errors.ts';
const runtime=createV0Creators({postgres:process.env.V0_ORDERS_DATABASE_URL!,targetId:'legacy-local-18084-19190',origin:'http://127.0.0.1:18084',management:'http://127.0.0.1:19190'});
await runtime.ready;
const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
    try{
        const url=new URL(req.url!,'http://127.0.0.1:18188');
        if(url.pathname==='/readyz'){res.end(JSON.stringify({ready:true,target_id:'legacy-local-18084-19190'}));return;}
        if(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host) throw new BusinessError(403,'origin_not_allowed','拒绝跨站工单写入。');
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1024*1024)throw new BusinessError(413,'body_too_large','请求内容过大。');}
        let body:unknown={};if(raw){try{body=JSON.parse(raw);}catch{throw new BusinessError(400,'invalid_json','请求内容无效。');}}
        const value=await runtime.handle({operatorAuthorization:req.headers.authorization,method:req.method!,path:url.pathname,url,body,requestId:req.headers['idempotency-key']});
        res.end(JSON.stringify(value));
    }catch(error){const failure=asHttpFailure(error);res.statusCode=failure instanceof BusinessError?failure.status:500;
        res.end(JSON.stringify({error:failure instanceof BusinessError?{code:failure.code,message:failure.message}:{code:'internal_error',message:'工单服务暂时无法处理请求。'}}));
        if(!(failure instanceof BusinessError))console.error(error instanceof Error?error.stack:'work-order error');}
});
await new Promise<void>(resolve=>server.listen(18188,'127.0.0.1',resolve));
writeFileSync(new URL('../../.runtime/business-v0-local/work-orders.pid',import.meta.url),String(process.pid)+'\n');
console.log('v0 creator work orders ready at 127.0.0.1:18188, isolated archive, legacy authority 18084/19190');
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>server.close(()=>{void runtime.close();}));
