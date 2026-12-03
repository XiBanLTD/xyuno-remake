import type {PoolClient} from 'pg';
export type SupplementDeclaration={producer_name:string;content_producer:string;algorithm_name:string;actor:string;source:string;basis:string};
// This source is immutable input to a new declaration. Never UPDATE the old jobs,
// steps, retained records, or verification history when registering supplements.
const history=`SELECT 'history_'||encode(sha256(convert_to(jsonb_build_array(j.id,s.name)::text,'UTF8')),'hex') history_id,
 a.tenant_id,j.account_id,j.id job_id,s.name step_name,j.created_at original_task_created_at,
 encode(sha256(convert_to(s.result->>'text','UTF8')),'hex') original_content_hash,
 COALESCE(s.request->>'model','') model
 FROM generation_steps s JOIN generation_jobs j ON j.id=s.job_id JOIN accounts a ON a.id=j.account_id
 WHERE j.status='completed' AND s.name='answer' AND nullif(s.result->>'text','') IS NOT NULL
 AND s.result->'provenance' IS NULL
 AND NOT EXISTS(SELECT FROM content_provenance_records r WHERE r.job_id=j.id AND r.step_name=s.name)`;

export async function historicalSupplementSnapshot(client:PoolClient){
 const {rows:[snapshot]}=await client.query(`WITH history AS (${history}) SELECT count(*)::int candidates,
 encode(sha256(convert_to(COALESCE(string_agg(jsonb_build_array(history_id,tenant_id,account_id,job_id,step_name,original_task_created_at,original_content_hash,model)::text,E'\n' ORDER BY history_id),''),'UTF8')),'hex') source_anchor,
 count(*) FILTER(WHERE model='')::int missing_model FROM history`);
 return snapshot as {candidates:number;source_anchor:string;missing_model:number};
}
/** Caller owns transaction and migration. An unchanged retry keeps the first
 * actor, timestamp, identity and configuration snapshot permanently. */
export async function supplementHistoricalContent(client:PoolClient,declaration:SupplementDeclaration){
 const conflicts=await client.query(`WITH history AS (${history}) SELECT count(*)::int count FROM history h
 JOIN content_provenance_supplements p USING(history_id)
 WHERE p.original_content_hash<>h.original_content_hash OR p.tenant_id<>h.tenant_id OR p.account_id<>h.account_id OR p.model<>h.model`);
 if(conflicts.rows[0].count)throw new Error('Historical supplement source changed; original declarations were not overwritten');
 const inserted=await client.query(`WITH history AS (${history}), assigned AS (SELECT *, 'supplement_'||replace(gen_random_uuid()::text,'-','') id FROM history)
 INSERT INTO content_provenance_supplements(id,history_id,tenant_id,account_id,job_id,step_name,original_content_hash,original_task_created_at,metadata,producer_name,algorithm_name,model,supplemented_by,source,basis)
 SELECT id,history_id,tenant_id,account_id,job_id,step_name,original_content_hash,original_task_created_at,
 jsonb_build_object('Label','1','ContentProducer',$1::text,'ProduceID',id,'ReservedCode1',original_content_hash,'ContentPropagator',$1::text,'PropagateID','','ReservedCode2',''),
 $2,$3,model,$4,$5,$6 FROM assigned ON CONFLICT(history_id) DO NOTHING RETURNING id`,
 [declaration.content_producer,declaration.producer_name,declaration.algorithm_name,declaration.actor,declaration.source,declaration.basis]);
 return {inserted:inserted.rowCount??0,total:Number((await client.query('SELECT count(*) FROM content_provenance_supplements')).rows[0].count)};
}
