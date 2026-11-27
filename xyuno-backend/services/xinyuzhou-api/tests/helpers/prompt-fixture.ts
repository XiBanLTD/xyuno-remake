import { createServer, type IncomingMessage } from 'node:http';
import { temporaryPostgres } from './postgres.mjs';
import { createBusinessAdmin } from '../../src/runtime/business-admin.js';

export const promptActors = {
  'prompt-local-root': { id:'root', name:'本地验收管理员', role:'superadmin', tenant_id:null },
  'prompt-local-dealer': { id:'dealer-operator', name:'本地租户', role:'dealer', tenant_id:'tenant-a' },
  'prompt-local-admin': { id:'tenant-operator', name:'本地授权运营', role:'admin', tenant_id:'tenant-a', permissions:['product.prompt.manage'] },
  'prompt-local-denied': { id:'limited-operator', name:'本地受限运营', role:'admin', tenant_id:'tenant-a', permissions:[] },
};
async function read(req:IncomingMessage) { const chunks:Buffer[]=[]; for await(const chunk of req)chunks.push(Buffer.from(chunk));const raw=Buffer.concat(chunks).toString();return raw?JSON.parse(raw):{}; }
export async function promptFixture(port=0,authPort=0,promptDelivery?:Parameters<typeof createBusinessAdmin>[5]) {
  const temporary=temporaryPostgres();
  const auth=createServer(async(req,res)=>{
    const send=(status:number,data:unknown)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
    const path=req.url?.split('?')[0],token=req.headers.authorization?.replace(/^Bearer /,''),principal=promptActors[token as keyof typeof promptActors];
    if(path==='/api/admin-auth/me'&&req.method==='POST')return send(200,{session_token:null});
    if(path==='/api/admin-auth/config')return send(200,{password:true,token:true,sms:false});
    if(path==='/api/admin-auth/login/token'||path==='/api/admin-auth/login/password') {
      const body=await read(req),key=body.token??(body.username==='root'&&body.password==='prompt-local-only'?'prompt-local-root':'');
      if(!Object.hasOwn(promptActors,key))return send(401,{error:{message:'仅接受隔离测试凭据。'}});
      return send(200,{session_token:key,expires_at:new Date(Date.now()+3600000).toISOString()});
    }
    if(!principal)return send(401,{error:{message:'隔离管理身份无效。'}});
    if(path==='/api/bootstrap')return send(200,{principal});
    if(path==='/api/admin-auth/me')return send(200,{principal,profile:principal,login_method:'token'});
    if(path==='/api/admin-auth/logout')return send(200,{});
    return send(404,{error:{message:'验收认证接口不存在。'}});
  });
  await new Promise<void>(resolve=>auth.listen(authPort,'127.0.0.1',resolve));
  const address=auth.address();if(!address||typeof address==='string')throw Error('Missing fixture address');
  const management=`http://127.0.0.1:${address.port}`;
  const business=createBusinessAdmin(temporary.config,management,undefined,undefined,undefined,promptDelivery);
  await business.ready;
  const server=createServer(async(req,res)=>{
    try {
      const url=new URL(req.url??'/','http://local.invalid');
      // Only admission needs this empty fixture response; Prompt routes use the real business ingress.
      if(url.pathname==='/admin/v1/product/overview') {
        const authorization=await fetch(management+'/api/bootstrap',{headers:{authorization:req.headers.authorization??''}});
        if(!authorization.ok){res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({code:'unauthorized',data:null,message:'无效隔离身份'}));return;}
        res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({code:'ok',data:{},message:'隔离验收'}));return;
      }
      const result=await business.route(req,url,await read(req),res);
      if(res.writableEnded)return;
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({code:'ok',data:result,message:'成功'}));
    }catch(error){const failure=error as Error&{status?:number;code?:string};res.writeHead(failure.status??500,{'content-type':'application/json'});res.end(JSON.stringify({code:failure.code??'internal',data:null,message:failure.message}));}
  });
  await new Promise<void>(resolve=>server.listen(port,'127.0.0.1',resolve));
  const appAddress=server.address();if(!appAddress||typeof appAddress==='string')throw Error('Missing fixture address');
  return {url:`http://127.0.0.1:${appAddress.port}`,management,async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await business.close();auth.closeAllConnections();await new Promise<void>(resolve=>auth.close(()=>resolve()));temporary.close();}};
}
