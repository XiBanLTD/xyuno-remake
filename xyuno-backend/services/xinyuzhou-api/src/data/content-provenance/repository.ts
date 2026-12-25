import type {Database} from '../database.js';
import type {ProvenanceStore,ProvenanceRecord,ProvenanceScope,FilingSetting} from '../../business/ports/content-provenance.js';
import {BusinessError} from '../../shared/rule-error.js';
export type LocalImageExample={id:string;tenant_id:string;account_id:string;job_id:string;step_name:string;conversation_id:string;request_id:string;created_at:string;producer_name:string;algorithm_name:string;model:string;input_summary:string;asset_display_url?:string;preview_display_url?:string;metadata:ProvenanceRecord['metadata']};
export type LocalBusinessFields={kind:'business_fields';id:string;tenant_id:string;account_id:string;input_summary?:string;asset_display_url?:string;preview_display_url?:string};
/** Columns beyond the sort key and tenant scope that a request's filters read; the filtered set is computed from a projection that carries only these. */
type Needs={name:boolean;attachment:boolean;produce:boolean;input:boolean;filing:boolean};
export class PgProvenanceStore implements ProvenanceStore{
 constructor(private readonly db:Database,private readonly historySource?:string,private readonly localImageExamples:(LocalImageExample|LocalBusinessFields)[]=[]){}
 private exampleJoin(alias:string,id:string,account:string,tenant:string){return this.localImageExamples.length?`LEFT JOIN jsonb_to_recordset($LOCAL_IMAGE_EXAMPLES::jsonb) AS ${alias}(kind text,id text,tenant_id text,account_id text,job_id text,step_name text,conversation_id text,request_id text,created_at timestamptz,producer_name text,algorithm_name text,model text,input_summary text,asset_display_url text,preview_display_url text,metadata jsonb)
 ON ${alias}.id=${id} AND ${alias}.account_id=${account} AND ${alias}.tenant_id=${tenant}`:'';}

 // `summary` false leaves out the per-image `LATERAL`; the columns it feeds (`content`, `conversation_id`, `source`) are then placeholders, which only a projection that does not read them may use.
 private records(selectedPage?:string,summary=true){
  const retained=`SELECT r.*,NULL::text source,NULL::text explicit_label_status,NULL::text implicit_label_status,
   NULL::jsonb supplemental_metadata,NULL::timestamptz supplemented_at,NULL::text supplemented_by,
   NULL::text supplemental_source,NULL::text supplemental_basis,NULL::text supplemental_producer_name,
   NULL::text supplemental_algorithm_name,NULL::text supplemental_model,NULL::text supplemental_status
   FROM content_provenance_records r${selectedPage?` WHERE EXISTS(SELECT 1 FROM ${selectedPage} selected WHERE selected.id=r.id)`:""}`;
  const ex=(key:string,fallback:string)=>this.localImageExamples.length?`COALESCE(example.${key},${fallback})`:fallback;
  const state=(yes:string,no:string)=>this.localImageExamples.length?`CASE WHEN example.id IS NOT NULL THEN '${yes}' ELSE '${no}' END`:`'${no}'::text`;
  const images=`SELECT im.id,owner.tenant_id,im.account_id,${ex('job_id','NULL::text')} job_id,${ex('step_name','NULL::text')} step_name,${ex('conversation_id',summary?'related.conversation_id':'NULL::text')} conversation_id,${ex('request_id',"''::text")} request_id,
   ${ex('created_at','im.updated_at')} created_at,'image'::text content_type,${summary?"COALESCE(related.summary,'')":"''::text"} content,''::text content_hash,
   ${ex('metadata','NULL::jsonb')} metadata,${ex('producer_name',"''::text")} producer_name,${ex('algorithm_name',"''::text")} algorithm_name,${ex('model',"''::text")} model,${state('local_image_example','existing_image_asset')} configuration_status,
   ${!summary?'NULL::text':this.localImageExamples.length?"CASE WHEN example.id IS NOT NULL THEN '图片生成任务 · 关联素材' ELSE '已有图片素材 · '||COALESCE(related.source,'上传图片') END":"'已有图片素材 · '||COALESCE(related.source,'上传图片')"} source,${state('unknown','not_applicable')} explicit_label_status,${state('missing','not_applicable')} implicit_label_status,
   NULL::jsonb supplemental_metadata,NULL::timestamptz supplemented_at,NULL::text supplemented_by,
   NULL::text supplemental_source,NULL::text supplemental_basis,NULL::text supplemental_producer_name,
   NULL::text supplemental_algorithm_name,NULL::text supplemental_model,NULL::text supplemental_status
   FROM assets im JOIN accounts owner ON owner.id=im.account_id
   ${this.exampleJoin('example','im.id','im.account_id','owner.tenant_id')}${this.localImageExamples.length?" AND example.kind IS DISTINCT FROM 'business_fields'":''}
   ${summary?`LEFT JOIN LATERAL (
    SELECT summary,source,conversation_id FROM (
     SELECT concat_ws(E'\\n',NULLIF(w.name,''),NULLIF(w.content->>'description',''),NULLIF(w.content->>'summary','')) summary,
      '关联作品'::text source,NULL::text conversation_id,1 priority,w.id resource
      FROM asset_references ar JOIN personal_works w ON w.id=ar.resource_id AND w.account_id=im.account_id
      WHERE ar.asset_id=im.id AND ar.account_id=im.account_id AND ar.kind='work'
     UNION ALL SELECT c.title,'关联会话',c.id,2,c.id FROM asset_references ar JOIN conversations c ON c.id=ar.resource_id AND c.account_id=im.account_id
      WHERE ar.asset_id=im.id AND ar.account_id=im.account_id AND ar.kind='conversation'
     UNION ALL SELECT p.name,'关联角色',NULL::text,3,p.id FROM asset_references ar JOIN personas p ON p.id=ar.resource_id AND p.account_id=im.account_id
      WHERE ar.asset_id=im.id AND ar.account_id=im.account_id AND ar.kind='persona'
    ) candidates WHERE NULLIF(btrim(summary),'') IS NOT NULL ORDER BY priority,resource LIMIT 1
   ) related ON true`:''} WHERE im.status='ready'${selectedPage?` AND EXISTS(SELECT 1 FROM ${selectedPage} selected WHERE selected.id=im.id)`:''}`;
  if(!this.historySource)return retained+' UNION ALL '+images;
  // Only the final user-facing answer of a completed historical job is exposed.
  // This is a read projection: it never creates a provenance declaration or writes the archive.
  return `${retained} UNION ALL SELECT
    'history_'||encode(sha256(convert_to(jsonb_build_array(j.id,s.name)::text,'UTF8')),'hex') id,
    a.tenant_id,j.account_id,j.id job_id,s.name step_name,j.conversation_id,s.request_id,
    j.created_at,'text'::text content_type,s.result->>'text' content,
    encode(sha256(convert_to(s.result->>'text','UTF8')),'hex') content_hash,
    NULL::jsonb metadata,''::text producer_name,''::text algorithm_name,
    COALESCE(s.request->>'model','') model,'historical_unmarked'::text configuration_status,
    $HISTORY_SOURCE::text source,'unknown'::text explicit_label_status,'missing'::text implicit_label_status,
    CASE WHEN p.original_content_hash=encode(sha256(convert_to(s.result->>'text','UTF8')),'hex')
      AND p.tenant_id=a.tenant_id AND p.account_id=j.account_id AND p.model=COALESCE(s.request->>'model','') THEN p.metadata ELSE NULL END supplemental_metadata,
    p.supplemented_at,p.supplemented_by,p.source supplemental_source,p.basis supplemental_basis,
    p.producer_name supplemental_producer_name,p.algorithm_name supplemental_algorithm_name,p.model supplemental_model,
    CASE WHEN p.id IS NULL THEN NULL WHEN p.original_content_hash=encode(sha256(convert_to(s.result->>'text','UTF8')),'hex')
      AND p.tenant_id=a.tenant_id AND p.account_id=j.account_id AND p.model=COALESCE(s.request->>'model','') THEN 'recorded' ELSE 'content_changed' END supplemental_status
    FROM generation_steps s JOIN generation_jobs j ON j.id=s.job_id JOIN accounts a ON a.id=j.account_id
    LEFT JOIN content_provenance_supplements p ON p.job_id=j.id AND p.step_name=s.name AND p.tenant_id=a.tenant_id AND p.account_id=j.account_id
    WHERE j.status='completed' AND s.name='answer' AND nullif(s.result->>'text','') IS NOT NULL
      ${selectedPage?`AND EXISTS(SELECT 1 FROM ${selectedPage} selected WHERE selected.job_id=j.id AND selected.step_name=s.name)`:''}
      AND NOT EXISTS(SELECT FROM content_provenance_records existing WHERE existing.job_id=j.id AND existing.step_name=s.name) UNION ALL ${images}`;
 }
 /** Full projection by default. With `needs` it keeps the same row set (every join below matches at most one row, and the local-example join, which can repeat an id, is always kept)
  * but computes only the sort key, the scope columns and the columns the request's filters read. */
 private projection(args:unknown[],selectedPage?:string,prefix='',needs?:Needs){
  let records=this.records(selectedPage,!needs||needs.name);
  if(this.historySource){args.push(this.historySource);records=records.replace('$HISTORY_SOURCE','$'+args.length);}
  // Names are display summaries, not original titles. Only the same owner's task
  // may supply the user's input; model prompts and unrelated account data stay out.
  const localInput=this.localImageExamples.length?'local_example.input_summary,':'';
  const contentName=`NULLIF(left(btrim(split_part(regexp_replace(regexp_replace(replace(r.content,E'\\r',''),'<!--.*?-->|</?[[:alpha:]_][^<>]*>','','g'),'^[[:space:]]+','',''),E'\\n',1)),60),'') content_name`;
  const attachmentId="CASE WHEN r.content_type='image' THEN r.id ELSE o.attachment_id::text END attachment_id";
  const produceId="CASE WHEN r.content_type='image' THEN registration.produce_id::text ELSE o.produce_id END produce_id";
  const inputSummary=`NULLIF(left(regexp_replace(COALESCE(${localInput}NULLIF(j.result#>>'{user_message,text}',''),NULLIF(j.input->>'text',''),j.input->>'instruction'),'[[:space:]]+',' ','g'),160),'') input_summary`;
  const filingStatus="COALESCE(filing.status,'not_recorded')::text filing_status";
  const columns=needs?['r.id','r.tenant_id','r.account_id','r.job_id','r.step_name','r.created_at','r.content_type','r.configuration_status',
    ...(needs.name?[contentName]:[]),...(needs.attachment?[attachmentId]:[]),...(needs.produce?[produceId]:[]),...(needs.input?[inputSummary]:[]),...(needs.filing?[filingStatus]:[])].join(',')
   :`r.*,${this.localImageExamples.length?'local_example.asset_display_url,local_example.preview_display_url,':''}${contentName},
    CASE WHEN r.content_type='image' THEN 'related_image_text' ELSE 'content_first_line' END content_name_source,
    ${attachmentId},
    ${produceId},
    CASE WHEN r.content_type='image' THEN registration.registered_at ELSE o.registered_at END registered_at,
    CASE WHEN r.content_type='image' THEN 'asset_registration'::text ELSE NULL::text END produce_id_kind,CASE WHEN r.content_type='image' THEN r.id||'.webp' ELSE o.file_name END file_name,
    CASE WHEN r.content_type='image' THEN 'image/webp' ELSE o.mime_type END attachment_mime_type,
    COALESCE(im.bytes,o.byte_size) attachment_bytes,im.object_key image_object_key,im.width image_width,im.height image_height,
    ${inputSummary},
    CASE ${this.localImageExamples.length?"WHEN r.configuration_status='local_image_example' THEN jsonb_build_object('synthetic',true,'source','local_image_provenance_examples')":''} WHEN j.input#>'{local_seed,synthetic}'='true'::jsonb AND j.input#>>'{local_seed,source}'='local_development_examples'
      THEN j.input->'local_seed' ELSE NULL END source_provenance,
    ${filingStatus},filing.updated_at filing_updated_at`;
  const joins=[
   (!needs||needs.filing)&&"LEFT JOIN content_provenance_filing_settings filing ON filing.tenant_id=r.tenant_id AND filing.model=r.model AND NULLIF(btrim(r.model),'') IS NOT NULL",
   (!needs||needs.attachment||needs.produce)&&'LEFT JOIN content_output_assets o ON o.record_id=r.id AND o.tenant_id=r.tenant_id AND o.account_id=r.account_id AND o.content_hash=r.content_hash',
   this.exampleJoin('local_example','r.id','r.account_id','r.tenant_id'),
   !needs&&"LEFT JOIN assets im ON r.content_type='image' AND im.id=r.id AND im.account_id=r.account_id AND im.status='ready'",
   (!needs||needs.produce)&&"LEFT JOIN content_asset_registrations registration ON r.content_type='image' AND registration.asset_id=r.id AND registration.account_id=r.account_id AND registration.tenant_id=r.tenant_id",
   (!needs||needs.input)&&`LEFT JOIN generation_jobs j ON j.id=r.job_id AND j.account_id=r.account_id
    AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=j.account_id AND a.tenant_id=r.tenant_id)`,
  ].filter(Boolean).join('\n   ');
  const query=`WITH ${prefix}retained_records AS (${records}), ${prefix}records AS (
   SELECT ${columns}
   FROM ${prefix}retained_records r ${joins}
  )`;
  if(this.localImageExamples.length){args.push(JSON.stringify(this.localImageExamples));return query.replaceAll('$LOCAL_IMAGE_EXAMPLES','$'+args.length);}
  return query;
 }

 async retainSynchronous(row:ProvenanceRecord){
 const result=await this.db.query(`INSERT INTO content_provenance_records AS existing(id,tenant_id,account_id,job_id,step_name,conversation_id,request_id,content,content_hash,metadata,producer_name,algorithm_name,model,configuration_status,created_at) VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,$11,$12,$13,$14)
 ON CONFLICT(job_id,step_name) DO UPDATE SET id=existing.id
 WHERE existing.id=excluded.id AND existing.tenant_id=excluded.tenant_id AND existing.account_id=excluded.account_id AND existing.content_hash=excluded.content_hash
 RETURNING id`,[row.id,row.tenant_id,row.account_id,row.job_id,row.step_name,row.request_id,row.content,row.content_hash,JSON.stringify(row.metadata),row.producer_name,row.algorithm_name,row.model,row.configuration_status,row.created_at]);
 if(!result.rows.length)throw new BusinessError('conflict','provenance_identity_conflict','同一生成编号已留存不同内容，保留待恢复记录以供核对。');
 }

 async list(scope:ProvenanceScope,q:Record<string,string>){return this.db.transaction(async client=>{
 const page=Number(q.page||1),page_size=Number(q.page_size||25);const args:unknown[]=[scope.superadmin,scope.tenant_id??null];const conditions=['($1 OR r.tenant_id=$2)'];
 const needs:Needs={name:false,attachment:false,produce:false,input:false,filing:false};   // columns the filters below read from the projection
 const add=(sql:string,value:unknown)=>{args.push(value);conditions.push(sql.replaceAll('?',`$${args.length}`));};
 if(q.q)add("(r.id ILIKE '%'||?||'%' OR r.account_id ILIKE '%'||?||'%')",q.q);
 if(q.user_query){
 const {rows:[schema]}=await client.query<{enabled:boolean}>("SELECT to_regclass(format('%I.email_accounts', current_schema())) IS NOT NULL AS enabled");
 const email=schema.enabled?"OR EXISTS(SELECT 1 FROM email_accounts e WHERE e.account_id=a.id AND strpos(lower(e.email),lower(?))>0)":"";
 add(`(strpos(lower(r.account_id),lower(?))>0 OR EXISTS(SELECT 1 FROM accounts a LEFT JOIN account_contact_phones p ON p.account_id=a.id WHERE a.id=r.account_id AND a.tenant_id=r.tenant_id AND (strpos(lower(concat_ws(' ',a.upstream_user_id,a.display->>'name',p.phone)),lower(?))>0 ${email})))`,q.user_query);
 }
 if(q.user_id)add('r.account_id=?',q.user_id);
 if(q.content_id)add('strpos(lower(r.id),lower(?))>0',q.content_id);
 // Historical row IDs are not ProduceIDs, including records with later supplements.
 if(q.produce_id){needs.produce=true;add("strpos(lower(COALESCE(r.produce_id,CASE WHEN r.configuration_status NOT IN ('historical_unmarked','existing_image_asset') THEN r.id END)),lower(?))>0",q.produce_id);}
 if(q.content_type)add('r.content_type=?',q.content_type);
 if(q.content_name){needs.name=true;add('strpos(lower(r.content_name),lower(?))>0',q.content_name);}
 if(q.task_id)add('strpos(lower(r.job_id),lower(?))>0',q.task_id);
 if(q.input_summary){needs.input=true;add('strpos(lower(r.input_summary),lower(?))>0',q.input_summary);}
 if(q.attachment_status==='unlinked'){needs.attachment=true;conditions.push('r.attachment_id IS NULL');}
 if(q.attachment_status==='linked'){needs.attachment=true;conditions.push('r.attachment_id IS NOT NULL');}
 if(q.attachment_id){needs.attachment=true;add('strpos(lower(r.attachment_id),lower(?))>0',q.attachment_id);}
 if(q.filing_status){needs.filing=true;add('r.filing_status=?',q.filing_status);}
 if(q.start_date)add('r.created_at>=?::date',q.start_date);if(q.end_date)add("r.created_at<?::date+interval '1 day'",q.end_date);
 const where=conditions.join(' AND '),projection=this.projection(args,undefined,'',needs);
 // Apply every filter once, on a projection that carries only the columns the filters read, then count that set and take the page from it.
 // Hashes, original content and supplementary evidence are hydrated (full projection) only for the page rows. One statement, so count and page
 // share a snapshot and the filtered projection is evaluated once. The single `t` row keeps `total` available when the page is empty.
 const hydrated=this.projection(args,'selected_page','page_').replace(/^WITH /,'');
 const rows=(await client.query<ProvenanceRecord&{pg_total:string;pg_has_row:boolean}>(`${projection}, filtered AS MATERIALIZED (
  SELECT r.id,r.job_id,r.step_name,r.created_at FROM records r WHERE ${where}
 ), selected_page AS MATERIALIZED (
  SELECT id,job_id,step_name,created_at FROM filtered ORDER BY created_at DESC,id LIMIT $${args.length+1} OFFSET $${args.length+2}
 ), ${hydrated} SELECT t.total AS pg_total,(r.id IS NOT NULL) AS pg_has_row,r.*
 FROM (SELECT count(*) total FROM filtered) t LEFT JOIN page_records r ON true ORDER BY r.created_at DESC,r.id`,[...args,page_size,(page-1)*page_size])).rows;
 const total=Number(rows[0].pg_total);
 const items=rows.filter(row=>row.pg_has_row).map(({pg_total,pg_has_row,...item})=>item as ProvenanceRecord);
 return {items,total,page,page_size};
 },{readOnlySnapshot:true});}
 async filingSettings(scope:ProvenanceScope){
  const args:unknown[]=[scope.superadmin,scope.tenant_id??null],projection=this.projection(args);
  return (await this.db.query<FilingSetting>(`${projection} SELECT tenant_id,model,max(filing_status) status,COALESCE(max(f.revision),0)::integer revision,max(f.updated_by) updated_by,max(f.updated_at) updated_at
   FROM records r LEFT JOIN content_provenance_filing_settings f USING(tenant_id,model)
   WHERE ($1 OR tenant_id=$2) AND NULLIF(btrim(model),'') IS NOT NULL
   GROUP BY tenant_id,model ORDER BY tenant_id,model`,args)).rows;
 }
 async saveFilingSetting(scope:ProvenanceScope,setting:FilingSetting,actor:string){
  return this.db.transaction(async client=>{
   const args:unknown[]=[scope.superadmin,scope.tenant_id??null],projection=this.projection(args);
   const visible=await client.query(`${projection} SELECT 1 FROM records WHERE tenant_id=$${args.length+1} AND model=$${args.length+2} AND ($1 OR tenant_id=$2) LIMIT 1`,[...args,setting.tenant_id,setting.model]);
   if(!visible.rows.length)throw new BusinessError('missing','filing_model_not_found','当前租户没有该模型的可见内容记录。');
   const result=await client.query<FilingSetting>(`INSERT INTO content_provenance_filing_settings(tenant_id,model,status,revision,updated_by)
    SELECT $1,$2,$3,1,$4 WHERE $5=0
    ON CONFLICT(tenant_id,model) DO NOTHING RETURNING *`,[setting.tenant_id,setting.model,setting.status,actor,setting.revision]);
   if(result.rows.length)return result.rows[0];
   const updated=await client.query<FilingSetting>(`UPDATE content_provenance_filing_settings SET status=$3,revision=revision+1,updated_by=$4,updated_at=now()
    WHERE tenant_id=$1 AND model=$2 AND revision=$5 RETURNING *`,[setting.tenant_id,setting.model,setting.status,actor,setting.revision]);
   if(!updated.rows.length)throw new BusinessError('conflict','filing_revision_conflict','备案配置已被更新，请重新读取后编辑。');
   return updated.rows[0];
  });
 }
 async detail(s:ProvenanceScope,id:string){const args:unknown[]=[id,s.superadmin,s.tenant_id??null],projection=this.projection(args);return this.db.transaction(async client=>{
  const row=(await client.query<ProvenanceRecord>(`${projection} SELECT * FROM records WHERE id=$1 AND ($2 OR tenant_id=$3)`,args)).rows[0];
  if(row?.content_type==='image')row.asset_references=(await client.query<{kind:string;id:string;name:string}>(`SELECT ar.kind,r.id,r.name FROM asset_references ar JOIN LATERAL (
   SELECT id,name FROM personal_works WHERE ar.kind='work' AND id=ar.resource_id AND account_id=ar.account_id
   UNION ALL SELECT id,title FROM conversations WHERE ar.kind='conversation' AND id=ar.resource_id AND account_id=ar.account_id
   UNION ALL SELECT id,name FROM personas WHERE ar.kind='persona' AND id=ar.resource_id AND account_id=ar.account_id
   UNION ALL SELECT id,name FROM shared_works WHERE ar.kind='publication' AND id=ar.resource_id AND account_id=ar.account_id
  ) r ON true WHERE ar.asset_id=$1 AND ar.account_id=$2 ORDER BY ar.kind,r.id`,[row.id,row.account_id])).rows;
  return row;
 },{readOnlySnapshot:true});}
 async attachment(s:ProvenanceScope,id:string){
  const record=await this.detail(s,id);if(record?.content_type!=='text'||!record.attachment_id)return undefined;
  return (await this.db.query<{file_name:string;mime_type:string;content_bytes:Buffer;content_hash:string;artifact_hash:string}>('SELECT file_name,mime_type,content_bytes,content_hash,artifact_hash FROM content_output_assets WHERE attachment_id=$1 AND record_id=$2 AND tenant_id=$3 AND account_id=$4 AND content_hash=$5',[record.attachment_id,id,record.tenant_id,record.account_id,record.content_hash])).rows[0];
 }
 async matchHistoricalContent(s:ProvenanceScope,hash:string){const args:unknown[]=[hash,s.superadmin,s.tenant_id??null],projection=this.projection(args);return this.db.transaction(async client=>(await client.query<ProvenanceRecord>(`${projection} SELECT * FROM records WHERE content_hash=$1 AND ($2 OR tenant_id=$3) AND configuration_status='historical_unmarked' ORDER BY created_at DESC,id LIMIT 10`,args)).rows,{readOnlySnapshot:true});}
 async match(s:ProvenanceScope,id:string,hash:string){const row=await this.detail(s,id);return row?.metadata&&row.content_hash===hash?[row]:[];}
}
