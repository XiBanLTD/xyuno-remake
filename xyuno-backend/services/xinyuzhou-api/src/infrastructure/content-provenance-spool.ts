import {mkdir,open,readdir,readFile,link,unlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {ProvenanceSpool} from '../business/content-provenance/retention.js';
import type {ProvenanceRecord} from '../business/ports/content-provenance.js';

export class FileProvenanceSpool implements ProvenanceSpool {
 constructor(private readonly directory:string){}
 private async syncDirectory(){const dir=await open(this.directory,'r');try{await dir.sync();}finally{await dir.close();}}
 async save(row:ProvenanceRecord){
  await mkdir(this.directory,{recursive:true,mode:0o700});
  // Distinct entries preserve differing results for the same request for diagnosis;
  // the database remains the authority for generation identity and idempotency.
  const key=row.id+'-'+randomUUID()+'.json',temporary=join(this.directory,'.'+key);
  const file=await open(temporary,'wx',0o600);
  try{await file.writeFile(JSON.stringify(row));await file.sync();}finally{await file.close();}
  await link(temporary,join(this.directory,key));
  await unlink(temporary);await this.syncDirectory();return key;
 }
 async entries(){
  await mkdir(this.directory,{recursive:true,mode:0o700});
  const entries=[];
  for(const key of (await readdir(this.directory)).sort()){
   if(!/^\.?aigc_[a-f0-9]{64}-[a-f0-9-]{36}\.json$/.test(key))continue;
   // Recover complete files left before publication after a crash. Give active
   // writers a minute to finish; malformed leftovers are reported, never deleted.
   if(key.startsWith('.')){
    let modified:number;
    try{modified=(await stat(join(this.directory,key))).mtimeMs;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
    if(Date.now()-modified<60000)continue;
   }
   entries.push(key);
  }
  return entries;
 }
 async read(key:string){
  const row=JSON.parse(await readFile(join(this.directory,key),'utf8')) as ProvenanceRecord;
  if(!row||typeof row.id!=='string'||!key.replace(/^\./,'').startsWith(row.id+'-')||typeof row.content!=='string'||typeof row.tenant_id!=='string'||typeof row.account_id!=='string'||typeof row.request_id!=='string')throw new Error('invalid_provenance_spool_record');
  return row;
 }
 async remove(key:string){await unlink(join(this.directory,key));await this.syncDirectory();}
}
