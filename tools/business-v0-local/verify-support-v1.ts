import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import {AssetsService} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/assets.ts';
import {ProductService} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/product.ts';
import {localAssetStorage} from '../../xyuno-backend/services/xinyuzhou-api/backend/assets/local-storage.mjs';
import {verifySupport} from './support-flow.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const local=`${root}/.runtime/dev-admin`;
const socket=readFileSync(`${local}/socket-path`,'utf8').trim();
if(!/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/.test(socket))throw Error('Expected isolated local database socket');
const database=existsSync(`${root}/.runtime/business-admin-local/history-preview.enabled`)?'xyuno_client_admin_history_20261117':'xyuno_client_admin_local';
const db=new Database(`postgresql://postgres@localhost/${database}?host=${socket}`,'webapp2');
const storage=localAssetStorage({directory:`${local}/local-assets/objects`,origin:'http://127.0.0.1:18194',secret:readFileSync(`${local}/local-assets/signing.key`,'utf8').trim()});
const assets=new AssetsService(db,storage,'http://127.0.0.1:19999');
const product=new ProductService(db,{works:{assets} as any,background:false});assets.product=product;
try {
 const response=await fetch('http://127.0.0.1:5175/api/admin-auth/login/password',{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://127.0.0.1:5175','Sec-Fetch-Site':'same-origin','X-XYUNO-Business-Session':'1'},body:JSON.stringify({username:readFileSync(`${local}/business-admin-username.txt`,'utf8').trim(),password:readFileSync(`${local}/business-admin-password.txt`,'utf8').trim()})});
 if(!response.ok)throw Error('Existing local administrator login failed');
 const session=await response.json() as {session_token:string};
 await verifySupport({root,version:'v1',db,product,assets,storage,token:session.session_token,base:'http://127.0.0.1:18187'});
} finally {await db.close();}
