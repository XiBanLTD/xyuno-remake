import type {Database} from '../database.js';
import type {ProvenanceStore,ProvenanceRecord,ProvenanceScope} from '../../business/ports/content-provenance.js';
import {BusinessError} from '../../business/rules.js';
export class PgProvenanceStore implements ProvenanceStore{
 constructor(private readonly db:Database,private readonly historySource?:string){}
 private records(){
  const retained=`SELECT r.*,NULL::text source,NULL::text explicit_label_status,NULL::text implicit_label_status FROM content_provenance_records r`;
  if(!this.historySource)return retained;
  // Only the final user-facing answer of a completed historical job is exposed.
  // This is a read projection: it never creates a provenance declaration or writes the archive.
  return `${retained} UNION ALL SELECT
    'history_'||encode(sha256(convert_to(jsonb_build_array(j.id,s.name)::text,'UTF8')),'hex') id,
    a.tenant_id,j.account_id,j.id job_id,s.name step_name,j.conversation_id,s.request_id,
    j.created_at,'text'::text content_type,s.result->>'text' content,
    encode(sha256(convert_to(s.result->>'text','UTF8')),'hex') content_hash,
    NULL::jsonb metadata,''::text producer_name,''::text algorithm_name,
    COALESCE(s.request->>'model','') model,'historical_unmarked'::text configuration_status,
    $HISTORY_SOURCE::text source,'unknown'::text explicit_label_status,'missing'::text implicit_label_status
    FROM generation_steps s JOIN generation_jobs j ON j.id=s.job_id JOIN accounts a ON a.id=j.account_id
    WHERE j.status='completed' AND s.name='answer' AND nullif(s.result->>'text','') IS NOT NULL
      AND NOT EXISTS(SELECT FROM content_provenance_records existing WHERE existing.job_id=j.id AND existing.step_name=s.name)`;
 }
 private projection(args:unknown[]){if(!this.historySource)return `WITH records AS (${this.records()})`;args.push(this.historySource);return `WITH records AS (${this.records().replace('$HISTORY_SOURCE','$'+args.length)})`;}

 async retainSynchronous(row:ProvenanceRecord){
 const result=await this.db.query(`INSERT INTO content_provenance_records AS existing(id,tenant_id,account_id,job_id,step_name,conversation_id,request_id,content,content_hash,metadata,producer_name,algorithm_name,model,configuration_status,created_at) VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,$11,$12,$13,$14)
 ON CONFLICT(job_id,step_name) DO UPDATE SET id=existing.id
 WHERE existing.id=excluded.id AND existing.tenant_id=excluded.tenant_id AND existing.account_id=excluded.account_id AND existing.content_hash=excluded.content_hash
 RETURNING id`,[row.id,row.tenant_id,row.account_id,row.job_id,row.step_name,row.request_id,row.content,row.content_hash,JSON.stringify(row.metadata),row.producer_name,row.algorithm_name,row.model,row.configuration_status,row.created_at]);
 if(!result.rows.length)throw new BusinessError('conflict','provenance_identity_conflict','同一生成编号已留存不同内容，保留待恢复记录以供核对。');
 }

 async list(scope:ProvenanceScope,q:Record<string,string>){return this.db.transaction(async client=>{
 const page=Number(q.page||1),page_size=Number(q.page_size||25);const args:unknown[]=[scope.superadmin,scope.tenant_id??null];const conditions=['($1 OR r.tenant_id=$2)'];
 const add=(sql:string,value:unknown)=>{args.push(value);conditions.push(sql.replaceAll('?',`$${args.length}`));};
 if(q.q)add("(r.id ILIKE '%'||?||'%' OR r.account_id ILIKE '%'||?||'%')",q.q);
 if(q.user_query){
 const {rows:[schema]}=await client.query<{enabled:boolean}>("SELECT to_regclass(format('%I.email_accounts', current_schema())) IS NOT NULL AS enabled");
 const email=schema.enabled?"OR EXISTS(SELECT 1 FROM email_accounts e WHERE e.account_id=a.id AND strpos(lower(e.email),lower(?))>0)":"";
 add(`(strpos(lower(r.account_id),lower(?))>0 OR EXISTS(SELECT 1 FROM accounts a LEFT JOIN account_contact_phones p ON p.account_id=a.id WHERE a.id=r.account_id AND a.tenant_id=r.tenant_id AND (strpos(lower(concat_ws(' ',a.upstream_user_id,a.display->>'name',p.phone)),lower(?))>0 ${email})))`,q.user_query);
 }
 if(q.user_id)add('r.account_id=?',q.user_id);if(q.produce_id)add('r.id=?',q.produce_id);if(q.content_type)add('r.content_type=?',q.content_type);
 if(q.start_date)add('r.created_at>=?::date',q.start_date);if(q.end_date)add("r.created_at<?::date+interval '1 day'",q.end_date);
 const where=conditions.join(' AND '),projection=this.projection(args);const total=Number((await client.query(`${projection} SELECT count(*) FROM records r WHERE ${where}`,args)).rows[0].count);
 const items=(await client.query<ProvenanceRecord>(`${projection} SELECT r.* FROM records r WHERE ${where} ORDER BY r.created_at DESC,r.id LIMIT $${args.length+1} OFFSET $${args.length+2}`,[...args,page_size,(page-1)*page_size])).rows;
 return {items,total,page,page_size};
 },{readOnlySnapshot:true});}
 async detail(s:ProvenanceScope,id:string){const args:unknown[]=[id,s.superadmin,s.tenant_id??null],projection=this.projection(args);return this.db.transaction(async client=>(await client.query<ProvenanceRecord>(`${projection} SELECT * FROM records WHERE id=$1 AND ($2 OR tenant_id=$3)`,args)).rows[0],{readOnlySnapshot:true});}
 async matchHistoricalContent(s:ProvenanceScope,hash:string){const args:unknown[]=[hash,s.superadmin,s.tenant_id??null],projection=this.projection(args);return this.db.transaction(async client=>(await client.query<ProvenanceRecord>(`${projection} SELECT * FROM records WHERE content_hash=$1 AND ($2 OR tenant_id=$3) AND configuration_status='historical_unmarked' ORDER BY created_at DESC,id LIMIT 10`,args)).rows,{readOnlySnapshot:true});}
 async match(s:ProvenanceScope,id:string,hash:string){return (await this.db.query<ProvenanceRecord>('SELECT * FROM content_provenance_records WHERE ($1 OR tenant_id=$2) AND id=$3 AND content_hash=$4 LIMIT 10',[s.superadmin,s.tenant_id??null,id,hash])).rows;}
}
