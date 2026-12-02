import {ContentProvenance} from '../business/content-provenance/service.js';
import {PgProvenanceStore} from '../data/content-provenance/repository.js';
import {embedContentProvenance,readContentProvenance} from '../infrastructure/content-provenance.js';
import {contentProvenanceConfig} from './content-provenance-config.js';
import type {Database} from '../data/database.js';
import {BusinessError} from '../business/rules.js';
import {CompletionRetention} from '../business/content-provenance/retention.js';
import {FileProvenanceSpool} from '../infrastructure/content-provenance-spool.js';
import {createHash} from 'node:crypto';
import {isAbsolute,join,resolve} from 'node:path';
import type {PoolConfig} from 'pg';
export function createContentProvenance(db:Database){return new ContentProvenance(new PgProvenanceStore(db,process.env.CONTENT_PROVENANCE_HISTORY_SOURCE),contentProvenanceConfig(),{
 embed:(content,mime,metadata)=>embedContentProvenance(content,mime,metadata).payload,
 read:(content,mime)=>{try{const result=readContentProvenance(content,mime);return {metadata:result.metadata,contentHash:result.originalHash};}catch{throw new BusinessError('invalid','invalid_provenance_file','文件标识格式无效或内容摘要不一致。');}},
});}
export function createCompletionRetention(db:Database,postgres:string|PoolConfig){
 const configured=process.env.AIGC_PROVENANCE_SPOOL_DIR;
 if(configured&&!isAbsolute(configured))throw new Error('AIGC_PROVENANCE_SPOOL_DIR must be an absolute local data directory');
 const config=typeof postgres==='string'?{connectionString:postgres}:postgres;
 const url=config.connectionString?new URL(config.connectionString):undefined;
 // Credential rotation must not orphan pending content; namespace only the DB identity.
 const namespace=createHash('sha256').update(JSON.stringify([config.host??url?.hostname??'localhost',config.port??url?.port??5432,config.database??url?.pathname??'',db.schema])).digest('hex');
 const spool=new FileProvenanceSpool(join(configured||resolve('.runtime/content-provenance-spool'),namespace));
 return new CompletionRetention(new PgProvenanceStore(db),spool,(event,row,error)=>console.error(event,{request_id:row?.request_id,account_id:row?.account_id,error:error instanceof Error?error.name:'unknown'}));
}
