// Complete explicitly identified local synthetic examples; no remote requests or original-content edits.
import assert from 'node:assert/strict';
import {readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.js';
import {createContentProvenance} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/content-provenance.js';
const root=resolve(import.meta.dirname,'../..'),apply=process.argv.includes('--apply');
assert.ok(process.argv.slice(2).every(arg=>['--apply','--dry-run'].includes(arg)));
const host=realpathSync(readFileSync(join(root,'.runtime/dev-admin/socket-path'),'utf8').trim());assert.match(host,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const db=new Database({host,user:'postgres',database:'xyuno_client_admin_history_20261117'},'webapp2');
const textId='aigc_b8d9bbde641b3729e3f6ef7a54a9c3a52488c7f76150413e058550aed851bb34',firstId='aigc_2aee2adfcd3dbc61feaf3a89e63ab0f24b3b4c761dd46f912dc96da2daaa2c8c',model='deepseek-v4-pro';
try{
 const identity=(await db.query("SELECT inet_server_addr() address,current_setting('data_directory') directory")).rows[0];assert.equal(identity.address,null);assert.equal(realpathSync(identity.directory),realpathSync(join(root,'.runtime/dev-admin/pgdata')));
 const text=(await db.query(`SELECT r.*,o.file_name,o.attachment_id,j.input FROM content_provenance_records r JOIN content_output_assets o ON o.record_id=r.id JOIN generation_jobs j ON j.id=r.job_id AND j.account_id=r.account_id WHERE r.id=$1`,[textId])).rows[0];
 assert.equal(text.tenant_id,'local-content-examples-20261203');assert.equal(text.input.local_seed.synthetic,true);assert.equal(text.input.local_seed.source,'local_development_examples');
 const first=(await db.query('SELECT * FROM content_provenance_records WHERE id=$1',[firstId])).rows[0];assert.equal(first.tenant_id,'provenance-simulation-local');assert.ok(first.content.startsWith('周末城市漫步'));
 const metadata={...text.metadata,PropagateID:'prop_'+createHash('sha256').update(textId+':web-publication').digest('hex').slice(0,32),ReservedCode2:`channel=web;model=${model};step=answer;charset=UTF-8`};
 assert.equal(createHash('sha256').update(text.content).digest('hex'),text.content_hash);
 if(apply){
  await db.transaction(async c=>{
   await c.query('UPDATE content_provenance_records SET model=$2,metadata=$3 WHERE id=$1 AND tenant_id=$4',[textId,model,JSON.stringify(metadata),text.tenant_id]);
   await c.query("UPDATE generation_steps SET request=jsonb_set(request,'{model}',to_jsonb($2::text)) WHERE job_id=$1 AND name=$3",[text.job_id,model,text.step_name]);
   await c.query(`UPDATE content_output_assets SET content_bytes=content_output_payload($2,$3::jsonb),artifact_hash=encode(sha256(content_output_payload($2,$3::jsonb)),'hex') WHERE record_id=$1 AND tenant_id=$4 AND content_hash=$5`,[textId,text.content,JSON.stringify(metadata),text.tenant_id,text.content_hash]);
   await c.query(`INSERT INTO content_provenance_filing_settings(tenant_id,model,status,revision,updated_by)
    SELECT tenant_id,$2,status,1,'local-example:user-authorized' FROM content_provenance_filing_settings WHERE tenant_id=$1 AND model=$3
    ON CONFLICT(tenant_id,model) DO NOTHING`,[text.tenant_id,model,'deepseek-chat']);
  });
  const file=join(root,'.runtime/business-admin-local/history-images/objects/provenance-examples.json'),document=JSON.parse(readFileSync(file,'utf8'));
  document.records=document.records.filter((r:{id:string})=>![textId,firstId].includes(r.id));
  for(const r of document.records)if(r.id==='asset_39afb002-d3cd-469d-a235-fb33cd03d213')r.model='qwen-image-2.0-pro';
  document.records.push({kind:'business_fields',id:textId,tenant_id:text.tenant_id,account_id:text.account_id,asset_display_url:`https://www.xyuno-ai.com/content-outputs/${text.attachment_id}/${text.file_name}`,preview_display_url:`https://www.xyuno-ai.com/content-preview/${textId}`},{kind:'business_fields',id:firstId,tenant_id:first.tenant_id,account_id:first.account_id,input_summary:'为周末城市漫步安排一条河岸、旧书店与咖啡馆相连的半日路线，补充雨天备选方案。'});
  writeFileSync(file,JSON.stringify(document,null,2)+'\n',{mode:0o600});
  const output=(await db.query('SELECT content_bytes FROM content_output_assets WHERE record_id=$1',[textId])).rows[0];
  const verified=await createContentProvenance(db).inspect({id:'local-example-verifier',role:'superadmin'},{file_name:text.file_name,mime_type:'application/json',content_base64:output.content_bytes.toString('base64')});
  assert.equal(verified.status,'matched');assert.equal(verified.artifact_hash_matches,true);assert.equal(verified.content_hash,text.content_hash);
 }
 console.log(JSON.stringify({mode:apply?'applied':'dry-run',synthetic:true,text_model:model,image_model:'qwen-image-2.0-pro',completed:[textId,firstId],original_text_sha256:text.content_hash,retained_artifact_verified:apply}));
}finally{await db.close();}
