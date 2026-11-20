import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {FfmpegRunner} from '../../src/infrastructure/preview-synthesis.js';
/** Actual loopback WS + actual isolated FFmpeg. No cloud or fabricated decoded WAV. */
export async function previewUpstreamFixture(t:{after(fn:()=>Promise<void>):void}){
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 t.after(async()=>{for(const socket of server.clients)socket.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));});
 const actions:string[]=[],headers:Record<string,unknown>[]=[],payloads:Record<string,unknown>[]=[];let held=false,rejectNext=false;
 server.on('connection',(socket,request)=>{headers.push(request.headers);socket.on('message',raw=>{
  const frame=JSON.parse(raw.toString()),task=frame.header.task_id;actions.push(frame.header.action);
  if(frame.header.action==='start_task'){
   payloads.push(frame.payload);socket.send(JSON.stringify({header:{action:'task_started',task_id:task,request_id:'preview-fixture',code:'20000001'}}));
   if(rejectNext){rejectNext=false;socket.send(JSON.stringify({header:{action:'task_error',task_id:task,code:'bad_voice',request_id:'preview-error',err_msg:'controlled rejection'}}));return;}
   if(held)return;
   // Reading must echo the submitted text; default preview may return a welcome phrase.
   const text=String(frame.payload.agent_basic_inputs?.user_input||'欢迎');
   socket.send(JSON.stringify({header:{action:'text_output',task_id:task},payload:{type:'agent_response_text',result:text}}));
   const pcm=Buffer.alloc(3200);for(let i=0;i<1600;i++)pcm.writeInt16LE(Math.round(Math.sin(i/10)*5000),i*2);socket.send(pcm);socket.send(JSON.stringify({header:{action:'task_stage_end',task_id:task}}));
  }else if(frame.header.action==='end_task'&&!held)socket.send(JSON.stringify({header:{action:'task_ended',task_id:task,code:'20000001'}}));
 });});
 const ffmpegRunner:FfmpegRunner=async(directory,args)=>{await promisify(execFile)('docker',['run','--rm','--network','none','-v',directory+':'+directory,'xyuno-voice-media:acceptance','ffmpeg',...args],{timeout:20000,maxBuffer:1024*1024});};
 return {url:'ws://127.0.0.1:'+(server.address() as {port:number}).port,actions,headers,payloads,ffmpegRunner,setHeld(value:boolean){held=value;},rejectNext(){rejectNext=true;}};
}
