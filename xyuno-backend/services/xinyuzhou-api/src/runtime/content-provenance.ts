import {ContentProvenance} from '../business/content-provenance/service.js';
import {PgProvenanceStore} from '../data/content-provenance/repository.js';
import {embedContentProvenance,readContentProvenance} from '../infrastructure/content-provenance.js';
import {localImageExamples} from './content-provenance-local-examples.js';
import {contentProvenanceConfig} from './content-provenance-config.js';
import type {Database} from '../data/database.js';
import {BusinessError} from '../business/rules.js';
import {CompletionRetention} from '../business/content-provenance/retention.js';
import {FileProvenanceSpool} from '../infrastructure/content-provenance-spool.js';
import {createHash} from 'node:crypto';
import {access} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {isAbsolute,join,resolve,basename} from 'node:path';
import type {PoolConfig} from 'pg';
export function createContentProvenance(db:Database,storage?:{sign(key:string):Promise<string>}){return new ContentProvenance(new PgProvenanceStore(db,process.env.CONTENT_PROVENANCE_HISTORY_SOURCE,localImageExamples(process.env.XINYUZHOU_LOCAL_ASSETS_DIRECTORY)),contentProvenanceConfig(),{
 embed:(content,mime,metadata)=>embedContentProvenance(content,mime,metadata).payload,
 read:(content,mime)=>{try{const result=readContentProvenance(content,mime);return {metadata:result.metadata,contentHash:result.originalHash,contentSha1:createHash('sha1').update(result.originalPayload).digest('hex')};}catch{throw new BusinessError('invalid','invalid_provenance_file','文件标识格式无效或内容摘要不一致。');}},
},storage?async key=>{
 const directory=process.env.XINYUZHOU_LOCAL_ASSETS_DIRECTORY;
 if(directory){try{await access(join(directory,basename(key)));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}}
 return storage.sign(key);
}:undefined,process.env.XINYUZHOU_LOCAL_ASSETS_DIRECTORY?async key=>{
 const file=join(process.env.XINYUZHOU_LOCAL_ASSETS_DIRECTORY!,basename(key));
 const sha256=createHash('sha256'),sha1=createHash('sha1');let bytes=0;
 try{for await(const chunk of createReadStream(file)){sha256.update(chunk);sha1.update(chunk);bytes+=chunk.length;}}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
 return {asset_sha256:sha256.digest('hex'),asset_sha1:sha1.digest('hex'),asset_bytes:bytes};
}:undefined);}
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
