import type {ProvenanceRecord,ProvenanceStore} from '../ports/content-provenance.js';

export interface ProvenanceSpool {
 save(row:ProvenanceRecord):Promise<string>;
 entries():Promise<string[]>;
 read(key:string):Promise<ProvenanceRecord>;
 remove(key:string):Promise<void>;
}
type Report=(event:string,row:Pick<ProvenanceRecord,'id'|'request_id'|'account_id'>|undefined,error:unknown)=>void;
/** The supplier has already completed: never retry inference or change its response.
 * A synced spool entry survives DB failure and process restart. If both storage
 * media fail, report the gap explicitly; no implementation can recover its text. */
export class CompletionRetention {
 private recovering:Promise<void>|undefined;
 constructor(private readonly store:Pick<ProvenanceStore,'retainSynchronous'>,private readonly spool:ProvenanceSpool,private readonly report:Report){}
 async retain(row:ProvenanceRecord){
  let key:string|undefined;
  try{key=await this.spool.save(row);}catch(error){this.report('content_provenance_spool_failed',row,error);}
  try{await this.store.retainSynchronous(row);}
  catch(error){this.report(key?'content_provenance_retention_pending':'content_provenance_retention_lost',row,error);return;}
  if(key)try{await this.spool.remove(key);}catch(error){this.report('content_provenance_spool_cleanup_failed',row,error);}
 }
 recover(){
  if(this.recovering)return this.recovering;
  this.recovering=this.replay().finally(()=>{this.recovering=undefined;});
  return this.recovering;
 }
 private async replay(){
  let keys:string[];
  try{keys=await this.spool.entries();}catch(error){this.report('content_provenance_recovery_failed',undefined,error);return;}
  for(const key of keys){
   let row:ProvenanceRecord|undefined;
   try{row=await this.spool.read(key);await this.store.retainSynchronous(row);await this.spool.remove(key);}
   catch(error){this.report('content_provenance_recovery_pending',row,error);}
  }
 }
}
