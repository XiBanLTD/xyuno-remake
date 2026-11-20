import type { VoiceUpstreamReferences, VoiceRow } from '../ports/voices.js';
export interface VoiceReferenceDatabase {query(sql:string):{all(...values:string[]):unknown[]};}
/** Read the original upstream journal while the caller still holds the platform write lock. */
export class SqliteVoiceUpstreamReferences implements VoiceUpstreamReferences {
 constructor(private readonly database:VoiceReferenceDatabase){}
 async inspect(){const tables=new Set((this.database.query("SELECT name FROM sqlite_master WHERE type='table'").all() as {name:string}[]).map(r=>r.name));return {
  routes:tables.has('voice_preview_routes')?this.database.query('SELECT * FROM voice_preview_routes').all() as VoiceRow[]:[],
  snapshots:tables.has('cloud_snapshots')?(this.database.query("SELECT data FROM cloud_snapshots WHERE kind='app'").all() as {data:string}[]).map(r=>r.data):[],
  operations:tables.has('operations')?this.database.query("SELECT app_code,result FROM operations WHERE status IN ('running','uncertain')").all() as VoiceRow[]:[],
 };}
}
