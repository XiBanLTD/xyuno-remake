import type { IncomingMessage,ServerResponse } from 'node:http';
import type { ModelCallerService } from '../business/prompts/callers.js';
import { BusinessError } from './errors.js';
import { legacyAsync } from './failures.js';
export const promptIntegrationPath=/^\/integrations\/v1\/prompts(?:\/|$)/;
export function promptIntegration(service:ModelCallerService,req:IncomingMessage,url:URL,res:ServerResponse){
    return legacyAsync(async()=>{
        if(req.method!=='GET')throw new BusinessError(405,'method_not_allowed','Prompt 对外接口仅支持 GET。',{allow:['GET']});
        const match=/^\/integrations\/v1\/prompts\/([^/]+)\/versions\/([1-9][0-9]*)(\/file)?$/.exec(url.pathname);
        if(!match)throw new BusinessError(404,'not_found','Prompt 对外接口不存在。');
        if([...url.searchParams.keys()].some(key=>key!=='format')||url.searchParams.getAll('format').length>1)throw new BusinessError(400,'invalid_query','仅支持单个 format=markdown|xml 参数；当前接口只提供模板。');
        let id:string;try{id=decodeURIComponent(match[1]!);}catch{throw new BusinessError(400,'invalid_prompt_id','Prompt 编号编码无效。');}
        const authorization=req.headers.authorization;
        const token=authorization?.startsWith('Bearer ')?authorization.slice(7):undefined;
        const result=await service.fetch(token,id,match[2]!,url.searchParams.get('format')??'markdown');
        res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');
        if(match[3]){
            const bytes=Buffer.from(result.file.content,'utf8');
            res.writeHead(200,{'Content-Type':result.file.content_type,'Content-Disposition':`attachment; filename="${result.file.filename}"`,'Content-Length':bytes.length,'X-Prompt-SHA256':result.file.checksum});res.end(bytes);return;
        }
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(result));
    });
}
