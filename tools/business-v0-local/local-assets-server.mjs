// Shared v1 development object reader; the existing client writes the same
// private directory through the explicit local storage environment settings.
import http from 'node:http';
import { readFileSync,writeFileSync,existsSync,mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { localAssetStorage } from '../../xyuno-backend/services/xinyuzhou-api/backend/assets/local-storage.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const runtime=`${root}/.runtime/dev-admin/local-assets`;
mkdirSync(runtime,{recursive:true,mode:0o700});
const key=`${runtime}/signing.key`;
if(!existsSync(key))writeFileSync(key,randomBytes(32).toString('hex'),{mode:0o600});
const storage=localAssetStorage({directory:`${runtime}/objects`,origin:'http://127.0.0.1:18194',secret:readFileSync(key,'utf8').trim()});
const server=http.createServer(async(req,res)=>{try{if(await storage.serve(req,res))return;res.writeHead(404);res.end();}catch{res.writeHead(503);res.end();}});
server.listen(18194,'127.0.0.1',()=>{writeFileSync(`${runtime}/server.pid`,String(process.pid));console.log('Local private asset reader ready on 127.0.0.1:18194');});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
