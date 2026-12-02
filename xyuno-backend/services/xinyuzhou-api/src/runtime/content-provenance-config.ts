export function contentProvenanceConfig(){
 const producer_name=process.env.AIGC_PRODUCER_NAME?.trim()||'南京芯伴智能科技有限公司';
 // ContentProducer identifies the actual producer; it is not a filing number.
 return {producer_name,content_producer:process.env.AIGC_CONTENT_PRODUCER?.trim()||producer_name,algorithm_name:process.env.AIGC_ALGORITHM_NAME?.trim()||'芯宇宙智能内容生成算法'};
}
