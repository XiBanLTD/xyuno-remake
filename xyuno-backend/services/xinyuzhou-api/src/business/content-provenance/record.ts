import {createHash} from 'node:crypto';
import type {ProvenanceMetadata} from '../ports/content-provenance.js';
export type ProducerConfig={producer_name:string;content_producer:string;algorithm_name:string};
export function generationProvenance(content:string,jobId:string,step:string,model:string,config:ProducerConfig){
 const id='aigc_'+createHash('sha256').update(JSON.stringify([jobId,step])).digest('hex');
 const content_hash=createHash('sha256').update(content).digest('hex');
 const metadata:ProvenanceMetadata={Label:'1',ContentProducer:config.content_producer,ProduceID:id,ReservedCode1:content_hash,ContentPropagator:config.content_producer,PropagateID:'',ReservedCode2:''};
 return {id,content_hash,metadata,producer_name:config.producer_name,algorithm_name:config.algorithm_name,model,configuration_status:config.producer_name&&config.content_producer?'configured':'missing_producer_configuration'};
}
