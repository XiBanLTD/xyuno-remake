import type { PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Database } from '../database.js';
import { accounts } from '../schema/tables.js';
import { accountContentBytes } from '../repositories/account-content-bytes.js';
import type { ClientReportingStore, ClientReportingSettings, ClientReportingRecord, ClientReportingCheckpoint } from '../../business/ports/client-reporting.js';

const streams = ['account.summary', 'account.stats'] as const;
type Key = {stream:string;seq:string;attempts:number};
export class PgClientReportingStore implements ClientReportingStore {
 constructor(private readonly db:Database) {}
 async readSettings():Promise<ClientReportingSettings|null> {
  const {rows:[r]}=await this.db.query<{value:ClientReportingSettings}>("SELECT value FROM client_reporting_state WHERE key='settings'");
  return r?.value??null;
 }
 async saveSettings(settings:ClientReportingSettings) {
  await this.db.query("INSERT INTO client_reporting_state(key,value) VALUES('settings',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(settings)]);
 }
 private async lock(client:PoolClient,stream:string) {
  await client.query('SELECT last_seq FROM client_reporting_streams WHERE stream=$1 FOR UPDATE',[stream]);
 }
 private async emit(client:PoolClient,stream:string,id:string,data:unknown,deleted=false) {
  const {rows:[v]}=await client.query<{revision:string}>(`INSERT INTO client_reporting_versions(stream,account_id,revision) VALUES($1,$2,1)
   ON CONFLICT(stream,account_id) DO UPDATE SET revision=client_reporting_versions.revision+1 RETURNING revision::text`,[stream,id]);
  const {rows:[s]}=await client.query<{seq:string}>('UPDATE client_reporting_streams SET last_seq=last_seq+1 WHERE stream=$1 RETURNING last_seq::text AS seq',[stream]);
  const payload={type:stream,schema_version:1,entity_id:id,revision:v.revision,...(deleted?{deleted:true}:{data})};
  await client.query('INSERT INTO client_reporting_outbox(stream,seq,account_id,revision,payload) VALUES($1,$2,$3,$4,$5)',[stream,s.seq,id,v.revision,JSON.stringify(payload)]);
 }
 async produceSummaries(limit:number):Promise<number> {
  return this.db.transaction(async client=>{
   await this.lock(client,streams[0]);
   const {rows:[state]}=await client.query<{value:{cursor:string;done:boolean}}>("SELECT value FROM client_reporting_state WHERE key='summary-backfill'");
   if(!state?.value.done) {
    const {rows}=await client.query<{id:string}>('SELECT id FROM accounts WHERE id>$1 ORDER BY id LIMIT $2',[state?.value.cursor??'',limit]);
    for(const {id} of rows) await client.query('INSERT INTO client_reporting_dirty(account_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
    await client.query("INSERT INTO client_reporting_state(key,value) VALUES('summary-backfill',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify({cursor:rows.at(-1)?.id??state?.value.cursor??'',done:rows.length<limit})]);
   }
   const {rows:dirty}=await client.query<{account_id:string}>('SELECT account_id FROM client_reporting_dirty ORDER BY account_id LIMIT $1 FOR UPDATE',[limit]);
   const {rows:[emailSchema]}=await client.query<{enabled:boolean}>("SELECT to_regclass(format('%I.email_accounts',current_schema())) IS NOT NULL AS enabled");
   for(const {account_id:id} of dirty) {
    // One committed statement freezes every summary field. Concurrent writers waiting
    // on the dirty row re-invalidate after this transaction commits; no update is lost.
    const {rows:[r]}=await client.query<{deleted:boolean;data:unknown}>(`SELECT a.product_status='deleted' AS deleted,jsonb_build_object(
     'tenant_id',a.tenant_id,'status',a.product_status,'created_at',a.created_at,'upstream_user_id',a.upstream_user_id,
     'display_name',a.display->>'name','registration_source',CASE WHEN m.created_by_admin THEN 'admin' ELSE a.registration_source END,
     'xiaohongshu_id',a.xiaohongshu_id,'suspension_reason',a.suspension_reason,'email',${emailSchema.enabled?'(SELECT email FROM email_accounts WHERE account_id=a.id)':'NULL::text'},
     'phone',p.phone,'is_beta',coalesce(m.is_beta,false),'account_revision',a.revision) AS data
     FROM accounts a LEFT JOIN account_management m ON m.account_id=a.id LEFT JOIN account_contact_phones p ON p.account_id=a.id WHERE a.id=$1`,[id]);
    if(r) await this.emit(client,streams[0],id,r.data,r.deleted);
    await client.query('DELETE FROM client_reporting_dirty WHERE account_id=$1',[id]);
   }
   return dirty.length;
  });
 }
 async produceStats(limit:number,intervalMinutes:number,now:Date):Promise<number> {
  return this.db.transaction(async client=>{
   await this.lock(client,streams[1]);
   const {rows:[r]}=await client.query<{value:{cursor:string;started:string;done:boolean}}>("SELECT value FROM client_reporting_state WHERE key='stats-cycle'");
   let cycle=r?.value;
   if(cycle?.done && now.getTime()-Date.parse(cycle.started)<intervalMinutes*60000) return 0;
   if(!cycle || cycle.done) cycle={cursor:'',started:now.toISOString(),done:false};
   // Reuse the customer list's content measurement expression and unknown-backfill semantics.
   const orm=drizzle({client});
   const rows=await orm.select({id:accounts.id, data:sql`jsonb_build_object('online_ms',coalesce(u.total_ms,0)::text,
    'last_active_at',u.last_active_at,'used_data_bytes',${accountContentBytes(accounts.id)})`})
    .from(accounts).leftJoin(sql`account_activity u`,sql`u.account_id=${accounts.id}`)
    .where(sql`${accounts.id}>${cycle.cursor} AND ${accounts.product_status}<>'deleted'`).orderBy(accounts.id).limit(limit);
   for(const row of rows) await this.emit(client,streams[1],row.id,row.data);
   await client.query("INSERT INTO client_reporting_state(key,value) VALUES('stats-cycle',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify({...cycle,cursor:rows.at(-1)?.id??cycle.cursor,done:rows.length<limit})]);
   return rows.length;
  });
 }
 async claim(owner:string,limit:number,leaseMs:number):Promise<ClientReportingRecord[]> {
  const {rows}=await this.db.query<ClientReportingRecord>(`WITH due AS (
   SELECT stream,seq FROM client_reporting_outbox WHERE next_attempt_at<=clock_timestamp()
    AND (state='pending' OR state='sending' AND lease_until<=clock_timestamp() OR state='blocked' AND receipt IS NULL)
   ORDER BY occurred_at,stream,seq LIMIT $2 FOR UPDATE SKIP LOCKED)
   UPDATE client_reporting_outbox o SET state='sending',owner=$1,lease_until=clock_timestamp()+$3*interval '1 millisecond',attempts=o.attempts+1
   FROM due WHERE o.stream=due.stream AND o.seq=due.seq RETURNING o.stream,o.seq::text,o.payload,o.attempts`,[owner,limit,leaseMs]);
  return rows;
 }
 async confirm(owner:string,outcomes:{stream:string;seq:string;attempts:number;result:'accepted'|'duplicate'|'stale'|'rejected';reason?:string;field?:string}[]) {
  await this.db.transaction(async client=>{
   for(const outcome of outcomes) {
    const result=await client.query(`UPDATE client_reporting_outbox SET state=$4,receipt=$5,last_error=$6,owner=NULL,lease_until=NULL
     WHERE stream=$1 AND seq=$2 AND owner=$3 AND state='sending' AND lease_until>clock_timestamp() AND attempts=$7 RETURNING account_id,revision,payload`,[outcome.stream,outcome.seq,owner,outcome.result==='accepted'||outcome.result==='duplicate'?'acked':'blocked',JSON.stringify(outcome),outcome.reason??null,outcome.attempts]);
    if ((outcome.result==='rejected'||outcome.result==='stale') && result.rows[0]) {
     const row=result.rows[0];
     await client.query(`UPDATE client_reporting_outbox old SET state='superseded',replacement_seq=newer.seq
      FROM LATERAL (SELECT seq FROM client_reporting_outbox WHERE stream=$1 AND account_id=$2 AND revision>$3
       AND state='acked' AND receipt->>'result' IN ('accepted','duplicate') ORDER BY revision DESC LIMIT 1) newer
      WHERE old.stream=$1 AND old.seq=$4 AND old.state='blocked'`,[outcome.stream,row.account_id,row.revision,outcome.seq]);
    }
    // All entity snapshots replace the complete corresponding field set. Only an
    // accepted/duplicate newer snapshot proves that a rejected predecessor is covered.
    if((outcome.result==='accepted'||outcome.result==='duplicate') && result.rows[0]) {
     const row=result.rows[0];
     await client.query(`UPDATE client_reporting_outbox SET state='superseded',replacement_seq=$4
      WHERE stream=$1 AND account_id=$2 AND revision<$3 AND state='blocked' AND receipt->>'result' IN ('rejected','stale')`,[outcome.stream,row.account_id,row.revision,outcome.seq]);
    }
   }
  });
 }
 async fail(owner:string,keys:Key[],nextAttemptAt:Date,error:string,blocked=false) {
  await this.db.transaction(async client=>{
   for(const key of keys) await client.query(`UPDATE client_reporting_outbox SET state=$4,next_attempt_at=$5,last_error=$6,owner=NULL,lease_until=NULL
    WHERE stream=$1 AND seq=$2 AND owner=$3 AND state='sending' AND lease_until>clock_timestamp() AND attempts=$7`,[key.stream,key.seq,owner,blocked?'blocked':'pending',nextAttemptAt,error,key.attempts]);
  });
 }
 async checkpoints():Promise<ClientReportingCheckpoint[]> {
  const {rows}=await this.db.query<ClientReportingCheckpoint>(`WITH watermarks AS (
   SELECT s.stream,coalesce(min(o.seq) FILTER(WHERE o.state NOT IN ('acked','superseded'))-1,s.last_seq) AS seq,
    count(o.seq) FILTER(WHERE o.state NOT IN ('acked','superseded'))::int AS pending,
    count(o.seq) FILTER(WHERE o.state='blocked')::int AS blocked,
    min(o.occurred_at) FILTER(WHERE o.state NOT IN ('acked','superseded')) AS oldest
   FROM client_reporting_streams s LEFT JOIN client_reporting_outbox o ON o.stream=s.stream GROUP BY s.stream,s.last_seq)
   SELECT w.stream,w.seq::text AS acked_through_seq,o.occurred_at AS acked_through_occurred_at,w.pending,w.blocked,w.oldest AS oldest_pending_at
   FROM watermarks w LEFT JOIN client_reporting_outbox o ON o.stream=w.stream AND o.seq=w.seq ORDER BY w.stream`);
  return rows.map(row=>({...row,acked_through_occurred_at:iso(row.acked_through_occurred_at),oldest_pending_at:iso(row.oldest_pending_at)}));
 }
}
function iso(value:unknown):string|null {return value instanceof Date?value.toISOString():typeof value==='string'?value:null;}
