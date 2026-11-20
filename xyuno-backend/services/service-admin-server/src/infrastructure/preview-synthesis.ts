import WebSocket from 'ws';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {PreviewSynthesizer,PreviewSynthesisConfig} from '../ports/voice-preview.js';
import {PREVIEW_PROMPT,READ_PROMPT,PreviewUpstreamFailure} from '../business/preview-values.js';
import {pythonJson} from '../business/synchronization/values.js';
const MAX_AUDIO=16*1024*1024;
export type FfmpegRunner=(directory:string,args:string[])=>Promise<void>;
export class FfmpegPreviewDecoder {
 constructor(private readonly runner:FfmpegRunner=async(_directory,args)=>{await promisify(execFile)('ffmpeg',args,{timeout:20000,maxBuffer:1024*1024});}){}
 async decode(bytes:Uint8Array,format:string,rate?:number){const directory=mkdtempSync(join(tmpdir(),'lingxin-preview-'));try{const source=join(directory,'source.audio'),output=join(directory,'preview.wav');writeFileSync(source,bytes);const raw=['pcm','s16le'].includes(format)?['-f','s16le','-ar',String(rate||16000),'-ac','1']:[];await this.runner(directory,['-v','error','-nostdin','-protocol_whitelist','file',...raw,'-i',source,'-fs',String(MAX_AUDIO),'-ac','1','-ar','16000','-c:a','pcm_s16le',output]);const decoded=readFileSync(output);if(decoded.length>=MAX_AUDIO)throw new PreviewUpstreamFailure('upstream','解码音频超过大小限制，未返回截断音频。');return decoded;}finally{rmSync(directory,{recursive:true,force:true});}}
}
export function previewPayload(config:PreviewSynthesisConfig){const prompt=config.preview_text?READ_PROMPT:PREVIEW_PROMPT,biz:Record<string,unknown>={};if(config.device_code)biz.device_code=config.device_code;if(config.conversation_variable)biz.conversation_template_params=[{name:config.conversation_variable,value:prompt}];return {input_mode:'no_voice',ai_app_code:config.app_code,agent_basic_inputs:{user_input:config.preview_text||PREVIEW_PROMPT},agent_ext_inputs:{play_prologue:false},...(Object.keys(biz).length?{biz_parameters:biz}:{})};}
export class WebSocketPreviewSynthesizer implements PreviewSynthesizer {
 constructor(private readonly decoder=new FfmpegPreviewDecoder(),private readonly url='wss://eagent.edu-aliyun.com/gw/ws/open/api/v1/agentChat'){}
 async synthesize(config:PreviewSynthesisConfig,taskId:string,format:string,rate:number|undefined,signal:AbortSignal,onChunk?:(chunk:Uint8Array)=>void,mark:(name:string)=>void=()=>{}){
  const timestamp=String(Date.now()),encode=(value:string)=>encodeURIComponent(value).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  const canonical=`app_id=${encode(config.app_id)}&sn=${encode(config.sn)}&timestamp=${encode(timestamp)}`;
  mark('ws_connect_start');const socket=new WebSocket(this.url,{headers:{app_id:config.app_id,sn:config.sn,timestamp,signature:createHmac('sha1',config.license_key).update(canonical).digest('base64')},handshakeTimeout:5000});socket.on('error',()=>{});
  const send=(action:string,payload:unknown={})=>socket.send(JSON.stringify({header:{action,task_id:taskId},payload}));let ended=false,requestId:string|null=null;const audio:Buffer[]=[],texts:string[]=[];let audioBytes=0,textCharacters=0;
  try{await once(socket,'open');mark('ws_connected');await new Promise<void>((resolve,reject)=>{
   let settled=false;const finish=(error?:unknown)=>{if(settled)return;settled=true;clearTimeout(deadline);clearInterval(cancelCheck);socket.off('message',message);socket.off('close',closed);socket.off('error',errored);error?reject(error):resolve();};
   const cancelled=()=>{if(signal.aborted){finish(new PreviewUpstreamFailure('conflict','语音播放已停止。'));return true;}return false;};
   const deadline=setTimeout(()=>finish(new PreviewUpstreamFailure('timeout','试听超时或上游未返回音频，请稍后重试。',undefined,requestId)),60000),cancelCheck=setInterval(cancelled,5000);
   const closed=()=>finish(new PreviewUpstreamFailure('upstream','上游试听连接提前关闭。')),errored=(error:Error)=>finish(error);
   const message=(raw:WebSocket.RawData,binary:boolean)=>{try{if(cancelled())return;if(binary){const chunk=Buffer.from(raw as Buffer);if(chunk.length)mark('first_audio');audioBytes+=chunk.length;if(audioBytes>8*1024*1024)throw new PreviewUpstreamFailure('upstream','试听音频超过大小限制，已结束任务。');audio.push(chunk);onChunk?.(chunk);return;}
    const event=JSON.parse(raw.toString()),header=event.header||{};if(header.task_id&&header.task_id!==taskId)throw new PreviewUpstreamFailure('upstream','上游试听任务编号不一致。');requestId=requestId||header.request_id||null;const code=String(header.code??event.code??''),action=header.action??event.action;
    if(code&&code!=='20000001'||['error','task_error'].includes(action)){let detail=String(header.err_msg||event.err_msg||header.message||'未提供错误详情');for(const key of ['license_key','license','app_key','enterprise_app_key','token'])if(config[key])detail=detail.split(String(config[key])).join('[已隐藏]');detail=Array.from(detail.split(/\s+/).filter(Boolean).join(' ')).slice(0,500).join('');throw new PreviewUpstreamFailure('upstream',`上游拒绝试听（${code||action}）：${detail}`,code,header.request_id||event.request_id||requestId);}
    const payload=event.payload||{};if(action==='task_started')mark('task_started');if(payload.type==='agent_response_text'){const text=typeof payload.result==='string'?payload.result:pythonJson(payload.result,false);if(text){mark('first_text');texts.push(text);textCharacters+=Array.from(text).length;if(textCharacters>8000)throw new PreviewUpstreamFailure('upstream','试听文本超出预期长度。');}}
    if(action==='task_stage_end')send('end_task');if(action==='task_ended'){ended=true;if(!audioBytes)finish(new PreviewUpstreamFailure('upstream','试听超时或上游未返回音频，请稍后重试。',undefined,requestId));else finish();}
   }catch(e){finish(e);}};
   socket.on('message',message);socket.once('close',closed);socket.once('error',errored);send('start_task',previewPayload(config));mark('start_task_sent');
  });}finally{if(!ended&&socket.readyState===WebSocket.OPEN){try{send('terminate_task');send('end_task');}catch{}}
   if(socket.readyState!==WebSocket.CLOSED){await new Promise<void>(resolve=>{const timer=setTimeout(()=>{socket.terminate();resolve();},2000);socket.once('close',()=>{clearTimeout(timer);resolve();});socket.close();});}}
  return {audio:await this.decoder.decode(Buffer.concat(audio),format,rate),text:texts.join(''),request_id:requestId};
 }
}
