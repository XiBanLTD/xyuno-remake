import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {LocalImageExample,LocalBusinessFields} from '../data/content-provenance/repository.js';

/** Opt-in examples live beside the explicitly configured local image cache only. */
export function localImageExamples(directory:string|undefined):(LocalImageExample|LocalBusinessFields)[]{
 if(!directory)return [];
 const file=join(directory,'provenance-examples.json');
 if(!existsSync(file))return [];
 const document=JSON.parse(readFileSync(file,'utf8'));
 if(document.version!==1||document.synthetic!==true||!Array.isArray(document.records))throw Error('invalid_local_image_examples');
 const ids=new Set<string>();
 for(const row of document.records){
  if(row.kind==='business_fields'){
   for(const key of ['id','tenant_id','account_id'])if(typeof row[key]!=='string'||!row[key].trim())throw Error('invalid_local_business_fields');
   if(!row.id.startsWith('aigc_')||ids.has(row.id))throw Error('invalid_local_business_identity');
   ids.add(row.id);continue;
  }
  for(const key of ['id','tenant_id','account_id','job_id','step_name','conversation_id','request_id','created_at','producer_name','algorithm_name','model','input_summary'])if(typeof row[key]!=='string'||!row[key].trim())throw Error('invalid_local_image_example_'+key);
  if(ids.has(row.id)||!Number.isFinite(Date.parse(row.created_at)))throw Error('invalid_local_image_example_identity');
  ids.add(row.id);
  for(const key of ['Label','ContentProducer','ProduceID','ReservedCode1','ContentPropagator','PropagateID','ReservedCode2'])if(typeof row.metadata?.[key]!=='string')throw Error('invalid_local_image_example_metadata');
 }
 return document.records;
}
