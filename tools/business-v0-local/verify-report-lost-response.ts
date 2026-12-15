// Failure injection is confined to this verification process, never the running service.
import {readFileSync} from 'node:fs';
import {createV0Creators} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/v0-creators.ts';
const root=new URL('../../',import.meta.url);
const runtimeDir=new URL('.runtime/business-v0-local/',root);
const metadata=JSON.parse(readFileSync(new URL('baseline-work-orders.json',runtimeDir),'utf8'));
const postgres=new URL(JSON.parse(readFileSync(new URL('.runtime/dev-admin/environment.json',root),'utf8')).WEBAPP2_DATABASE_URL);
postgres.pathname='/'+metadata.database;
const input=JSON.parse(readFileSync(process.argv[2],'utf8'));
const realFetch=globalThis.fetch;let dropped=false;
globalThis.fetch=async(input,options)=>{
 const response=await realFetch(input,options);
 if(options?.method==='POST'&&String(input).endsWith('/resolve')&&response.ok&&!dropped){dropped=true;await response.arrayBuffer();throw Error('Injected response loss after authoritative commit');}
 return response;
};
const runtime=createV0Creators({postgres:postgres.href,targetId:metadata.targetId,origin:metadata.origin,management:metadata.management});
try{
 const path='/admin/v1/product/work-orders/'+input.id+'/decide';
 const result=await runtime.handle({operatorAuthorization:'Bearer '+readFileSync(new URL('admin.token',runtimeDir),'utf8').trim(),method:'POST',path,url:new URL(path,'http://127.0.0.1:18188'),
 body:{revision:input.revision,conclusion:'upheld',action:'hide',reason:'本地响应丢失验收'},requestId:'lost-response:'+input.id});
 if(!dropped||(result as any).state!=='unknown')throw Error('Expected unknown after actual old HTTP response loss');
 console.log(JSON.stringify({id:input.id,state:(result as any).state,dropped_after_commit:dropped}));
}finally{await runtime.close();}
