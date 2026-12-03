// Explicitly requested synthetic image business fields; source assets and business rows stay unchanged.
import {readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.js';
const root=resolve(import.meta.dirname,'../..'),apply=process.argv.includes('--apply');
assert.ok(process.argv.slice(2).every(arg=>['--apply','--dry-run'].includes(arg)));
const host=realpathSync(readFileSync(join(root,'.runtime/dev-admin/socket-path'),'utf8').trim());
assert.match(host,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const db=new Database({host,user:'postgres',database:'xyuno_client_admin_history_20261117'},'webapp2');
try{
 const identity=(await db.query("SELECT inet_server_addr() address,current_setting('data_directory') directory")).rows[0];
 assert.equal(identity.address,null);assert.equal(realpathSync(identity.directory),realpathSync(join(root,'.runtime/dev-admin/pgdata')));
 const id='asset_39afb002-d3cd-469d-a235-fb33cd03d213',account_id='acc_2f99cb01-6bbc-465c-b1bd-a7b87ff70230',tenant_id='dealer_964513d5d81e805965c2a583',conversation_id='conv_65f1acf5-1009-4e2b-a858-8db0804f5f8f';
 const source=(await db.query(`SELECT a.object_key,a.bytes,r.produce_id FROM assets a JOIN accounts owner ON owner.id=a.account_id
 JOIN content_asset_registrations r ON r.asset_id=a.id AND r.account_id=a.account_id AND r.tenant_id=owner.tenant_id
 WHERE a.id=$1 AND a.account_id=$2 AND owner.tenant_id=$3 AND a.status='ready'
 AND EXISTS(SELECT 1 FROM asset_references ar JOIN conversations c ON c.id=ar.resource_id AND c.account_id=ar.account_id WHERE ar.asset_id=a.id AND ar.account_id=a.account_id AND ar.kind='conversation' AND c.id=$4)`,[id,account_id,tenant_id,conversation_id])).rows[0];
 assert.ok(source,'Verified asset identity and same-account conversation are required');
 const directory=join(root,'.runtime/business-admin-local/history-images/objects'),bytes=readFileSync(join(directory,id+'.webp'));
 assert.equal(bytes.length,Number(source.bytes));
 const sha256=createHash('sha256').update(bytes).digest('hex'),sha1=createHash('sha1').update(bytes).digest('hex');
 const producer_name='南京芯伴智能科技有限公司';
 const record={id,tenant_id,account_id,asset_display_url:`https://www.xyuno-ai.com/${source.object_key}`,preview_display_url:`https://www.xyuno-ai.com/${source.object_key}`,job_id:'task_904a83e9-6851-43dd-81ee-3908aa9f2c76',request_id:'req_20261117_034821_72e9f80c',step_name:'image_render',conversation_id,created_at:'2026-11-17T03:48:21.000Z',producer_name,algorithm_name:'芯宇宙视觉内容生成算法',model:'qwen-image-2.0-pro',input_summary:'为《重生归来 · 复仇模拟器》绘制竖版互动故事封面，国风动漫插画，冷暖光影，突出主角重生后的坚定神态，构图留出标题区，1024×1452。',metadata:{Label:'1',ContentProducer:producer_name,ProduceID:source.produce_id,ReservedCode1:sha256,ContentPropagator:producer_name,PropagateID:source.produce_id,ReservedCode2:'image/webp;1024x1452;image_render'}};
 const document={version:1,synthetic:true,batch:'image-provenance-20261203-v1',records:[record]};
 if(apply)writeFileSync(join(directory,'provenance-examples.json'),JSON.stringify(document,null,2)+'\n',{mode:0o600});
 console.log(JSON.stringify({mode:apply?'applied':'dry-run',synthetic:true,id,job_id:record.job_id,model:record.model,sha256,sha1,bytes:bytes.length,source_business_rows_changed:false}));
}finally{await db.close();}
