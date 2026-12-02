import type {Database} from '../database.js';
import type {VerificationStore,VerificationRow} from '../../business/ports/content-verifications.js';
import type {ProvenanceScope} from '../../business/ports/content-provenance.js';
export class PgVerificationStore implements VerificationStore{
 constructor(private readonly db:Database){}
 async reserve(r:Omit<VerificationRow,'created_at'|'updated_at'|'result'>){
 return this.db.transaction(async c=>{
 await c.query(`INSERT INTO business_archive.content_verifications(id,actor_id,tenant_id,request_id,fingerprint,file_name,file_size,mime_type,file_hash,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'processing') ON CONFLICT(actor_id,request_id) DO NOTHING`,[r.id,r.actor_id,r.tenant_id,r.request_id,r.fingerprint,r.file_name,r.file_size,r.mime_type,r.file_hash]);
 return (await c.query<VerificationRow>('SELECT * FROM business_archive.content_verifications WHERE actor_id=$1 AND request_id=$2',[r.actor_id,r.request_id])).rows[0];});}
 async finish(id:string,status:string,result:Record<string,unknown>){
 await this.db.query(`UPDATE business_archive.content_verifications SET status=$2,result=$3,updated_at=now() WHERE id=$1 AND status IN ('processing','system_error')`,[id,status,JSON.stringify(result)]);
 return (await this.db.query<VerificationRow>('SELECT * FROM business_archive.content_verifications WHERE id=$1',[id])).rows[0];}
 async list(s:ProvenanceScope,q:Record<string,string>){const args:unknown[]=[s.superadmin,s.tenant_id??null];const conditions=['($1 OR tenant_id=$2)'];const add=(sql:string,v:string)=>{args.push(v);conditions.push(sql.replaceAll('?',`$${args.length}`));};
 if(q.q)add("(file_name ILIKE '%'||?||'%' OR id ILIKE '%'||?||'%' OR file_hash ILIKE '%'||?||'%' OR request_id ILIKE '%'||?||'%')",q.q);if(q.status)add('status=?',q.status);if(q.actor_id)add('actor_id=?',q.actor_id);if(q.start_date)add('created_at>=?::date',q.start_date);if(q.end_date)add("created_at<?::date+interval '1 day'",q.end_date);
 const where=conditions.join(' AND '),page=Number(q.page||1),page_size=Number(q.page_size||25);
 const total=Number((await this.db.query(`SELECT count(*) FROM business_archive.content_verifications WHERE ${where}`,args)).rows[0].count);
 const items=(await this.db.query<VerificationRow>(`SELECT * FROM business_archive.content_verifications WHERE ${where} ORDER BY created_at DESC,id LIMIT $${args.length+1} OFFSET $${args.length+2}`,[...args,page_size,(page-1)*page_size])).rows;return {items,total,page,page_size};}
 async detail(s:ProvenanceScope,id:string){return (await this.db.query<VerificationRow>('SELECT * FROM business_archive.content_verifications WHERE id=$1 AND ($2 OR tenant_id=$3)',[id,s.superadmin,s.tenant_id??null])).rows[0];}
}
