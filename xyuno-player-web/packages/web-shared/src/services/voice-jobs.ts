import { productRequest, type ProductRow } from './product';
import { app } from '../store';
export async function voiceJob(job:ProductRow,onStatus:(status:string)=>void=()=>{}, onJob:(job:ProductRow)=>void=()=>{}, options: { signal?: AbortSignal; waitUntilTerminal?: boolean } = {}) {
  const key=app.key,started=Date.now();
  options.signal?.throwIfAborted();
  onJob(job);
  while(!['completed','failed','cancelled','pending_reconcile','uncertain'].includes(job.status)){
    if(key!==app.key)throw new Error('SK 已切换');
    onStatus(Date.now()-started>10000?'正忙':'···');
    options.signal?.throwIfAborted();
    if(!options.waitUntilTerminal && Date.now()-started>180000)throw new Error('音色仍在处理，请稍后查看进度。');
    await new Promise(resolve=>setTimeout(resolve,800));
    if(key!==app.key)throw new Error('SK 已切换');
    options.signal?.throwIfAborted();
    job=await productRequest('/voices/jobs/'+encodeURIComponent(job.id));
    options.signal?.throwIfAborted();
    if(key!==app.key)throw new Error('SK 已切换');
    onJob(job);
  }
  if(key!==app.key)throw new Error('SK 已切换');
  if(job.status!=='completed')throw new Error(job.message||(job.status==='cancelled'?'音色操作已取消。':job.status==='pending_reconcile'?'音色处理结果尚未确认，请稍后查看进度，避免重复提交。':'音色操作未完成，请稍后重试。'));
  if(!job.audio_available)return job;
  const audio=await productRequest('/voices/jobs/'+encodeURIComponent(job.id)+'/audio');
  if(key!==app.key)throw new Error('SK 已切换');
  const bytes=Uint8Array.from(atob(audio.data),c=>c.charCodeAt(0));
  return {...job,audio_url:URL.createObjectURL(new Blob([bytes],{type:audio.mime}))};
}
