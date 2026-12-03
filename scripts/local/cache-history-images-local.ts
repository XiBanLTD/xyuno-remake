import {readFileSync,realpathSync} from 'node:fs';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.js';

const root=resolve(import.meta.dirname,'../..'),directory=join(root,'.runtime/business-admin-local/history-images');
const host=realpathSync(readFileSync(join(root,'.runtime/dev-admin/socket-path'),'utf8').trim());
if(!/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/.test(host))throw Error('Refusing non-local database');
const db=new Database({host,user:'postgres',database:'xyuno_client_admin_history_20261117',port:5432},'webapp2');
type Asset={id:string;object_key:string;bytes:number};
let assets:Asset[];
try{assets=(await db.query<Asset>("SELECT id,object_key,bytes FROM assets WHERE status='ready' ORDER BY id")).rows;}finally{await db.close();}
for(const a of assets)if(!/^asset_[a-f0-9-]{36}$/.test(a.id)||a.object_key!==`webapp2-assets/${a.id}.webp`||a.bytes<=0||a.bytes>10*1024*1024)throw Error('Invalid stored image identity');
await mkdir(join(directory,'objects'),{recursive:true,mode:0o700});
const keyPath=join(directory,'signing.key');
try{await writeFile(keyPath,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
const valid=(bytes:Buffer,a:Asset)=>bytes.length===Number(a.bytes)&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
const pending:Asset[]=[],report:{id:string;bytes:number;sha256:string;source:string}[]=[],failures:{id:string;category:string;expected_bytes:number;actual_bytes?:number;http_status?:number}[]=[];
for(const asset of assets){
 let data:Buffer|undefined,source='verified_cache';
 try{data=await readFile(join(directory,'objects',asset.id+'.webp'));if(!valid(data,asset))throw Error('Existing cache bytes differ from asset');}
 catch(e){
  if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;
  // Some post-snapshot assets were uploaded to the existing local asset store.
  // Reuse only that exact asset's valid bytes; never substitute a placeholder.
  try{const existing=await readFile(join(root,'.runtime/dev-admin/local-assets/objects',asset.id+'.webp'));
   if(valid(existing,asset)){data=existing;source='existing_local_asset';await writeFile(join(directory,'objects',asset.id+'.webp'),existing,{mode:0o600});}
  }catch(localError){if((localError as NodeJS.ErrnoException).code!=='ENOENT')throw localError;}
 }
 if(data)report.push({id:asset.id,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),source});else pending.push(asset);
}
console.log(JSON.stringify({ready_assets:assets.length,cached:report.length,pending:pending.length,total_bytes:assets.reduce((n,a)=>n+Number(a.bytes),0)}));
if(pending.length){
 const remote=`import {assetStorageFromConfig} from '/home/serial/project/lingxin/webapp2/backend/assets/storage.mjs';
 const storage=assetStorageFromConfig();if(!storage)throw Error('Existing OSS storage unavailable');
 let input='';for await(const chunk of process.stdin)input+=chunk;
 const items=JSON.parse(input);
 for(const item of items){if(!/^webapp2-assets\\/asset_[a-f0-9-]{36}\\.webp$/.test(item.object_key))throw Error('Invalid manifest key');
 process.stdout.write(JSON.stringify({id:item.id,url:await storage.sign(item.object_key)})+'\\n');}`;
 const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
 // ssh reads its password from the terminal; no password is accepted by this script.
 const child=spawn('ssh',['-T','-p','2222','serial@10.1.20.95','/home/serial/.local/bin/node --input-type=module -e '+quote(remote)],{stdio:['pipe','pipe','inherit']});
 child.stdin.end(JSON.stringify(pending));
 const signed=new Map<string,string>();
 for await(const line of createInterface({input:child.stdout})){let row:{id:string;url:string};try{row=JSON.parse(line);}catch{throw Error('Remote signer returned non-JSON output');}if(!pending.some(a=>a.id===row.id))throw Error('Unexpected signed asset');signed.set(row.id,row.url);}
 const code=await new Promise<number|null>((done,fail)=>{child.on('error',fail);if(child.exitCode!==null)done(child.exitCode);else child.on('exit',done);});
 if(code!==0||signed.size!==pending.length)throw Error('Remote read-only signing incomplete');
 let cursor=0,downloaded=0,attempted=0;
 await Promise.all(Array.from({length:4},async()=>{
  while(cursor<pending.length){
   const asset=pending[cursor++],url=new URL(signed.get(asset.id)!);
   if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'+asset.object_key)throw Error('Unexpected signed object URL');
   let stage='transport',actual:number|undefined,status:number|undefined;
   try{
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(45000)});status=response.status;
    if(!response.ok){stage='http_status';await response.body?.cancel();throw Error('http');}
    const declared=Number(response.headers.get('content-length'));
    if(declared&&declared!==Number(asset.bytes)){stage='content_length';actual=declared;await response.body?.cancel();throw Error('length');}
    const data=Buffer.from(await response.arrayBuffer());actual=data.length;
    if(data.length!==Number(asset.bytes)){stage='byte_count';throw Error('length');}
    if(!valid(data,asset)){stage='webp_signature';throw Error('format');}
    stage='local_cache_write';
    const temporary=join(directory,'objects','.'+asset.id+'.part'),path=join(directory,'objects',asset.id+'.webp');
    await writeFile(temporary,data,{mode:0o600});await rename(temporary,path);
    report.push({id:asset.id,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),source:'existing_oss_object'});
    downloaded++;
   }catch{
    const failure={id:asset.id,category:stage,expected_bytes:Number(asset.bytes),...(actual===undefined?{}:{actual_bytes:actual}),...(status===undefined?{}:{http_status:status})};
    failures.push(failure);console.log(JSON.stringify({image_failure:failure}));
   }
   attempted++;if(attempted%25===0||attempted===pending.length)console.log(JSON.stringify({attempted,downloaded,failed:failures.length,total:pending.length}));
  }
 }));
}
await writeFile(join(directory,'manifest.json'),JSON.stringify({checked_at:new Date().toISOString(),source:'existing private OSS/local objects; no generated replacements',failures,assets:report.sort((a,b)=>a.id.localeCompare(b.id))},null,2),{mode:0o600});
console.log(JSON.stringify({verified_images:report.length,failed_images:failures.length,bytes:report.reduce((n,a)=>n+a.bytes,0),cache_directory:join(directory,'objects')}));

if(failures.length)process.exitCode=2;
