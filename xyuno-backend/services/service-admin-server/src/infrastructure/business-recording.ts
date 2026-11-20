import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {ManagementFailure} from '../business/errors.js';
const execute=promisify(execFile),maximum=5*1024*1024;
/** Same ffmpeg whitelist, time/output bounds and PCM shape as legacy recording(). */
export async function businessRecording(data:Uint8Array,mime:string,runner?:(directory:string,args:string[])=>Promise<void>){
 const type=mime.split(';')[0]!,suffix:Record<string,string>={'audio/wav':'.wav','audio/x-wav':'.wav','audio/mpeg':'.mp3','audio/mp3':'.mp3','audio/mp4':'.m4a','audio/x-m4a':'.m4a'};
 if(suffix[type])return {data,suffix:suffix[type]!};
 if(!['audio/webm','audio/ogg','application/ogg'].includes(type))throw new ManagementFailure('unsupported_media','请选择 WAV、MP3、M4A，或浏览器录制的 WebM/Opus 音频。');
 const directory=await mkdtemp(join(tmpdir(),'business-voice-')),input=join(directory,'recording'),output=join(directory,'sample.wav');
 try{
  await writeFile(input,data);
  try{const args=['-v','error','-nostdin','-protocol_whitelist','file','-format_whitelist','matroska,webm,ogg','-i',input,'-map','0:a:0','-vn','-t','121','-ac','1','-ar','24000','-c:a','pcm_s16le',output];if(runner)await runner(directory,args);else await execute('ffmpeg',args,{timeout:20000,maxBuffer:1024*1024});}
  catch{throw new ManagementFailure('unprocessable','录音无法转换，请改用 WAV、MP3 或 M4A。');}
  const result=await readFile(output);if(result.length>maximum)throw new ManagementFailure('too_large','转换后的录音超过 5MiB。');
  let sampleRate=0,blockAlign=0,bytes=0;
  if(result.toString('ascii',0,4)!=='RIFF'||result.toString('ascii',8,12)!=='WAVE')throw new ManagementFailure('unprocessable','录音无法转换，请改用 WAV、MP3 或 M4A。');
  for(let cursor=12;cursor+8<=result.length;){const chunk=result.toString('ascii',cursor,cursor+4),size=result.readUInt32LE(cursor+4),offset=cursor+8;if(offset+size>result.length)throw Error('Invalid converted wave chunk');if(chunk==='fmt '){sampleRate=result.readUInt32LE(offset+4);blockAlign=result.readUInt16LE(offset+12);}if(chunk==='data')bytes+=size;cursor=offset+size+(size%2);}
  if(bytes/blockAlign>sampleRate*120)throw new ManagementFailure('too_large','浏览器录音不能超过120秒，请剪短后重新提交。');
  return {data:result,suffix:'.wav'};
 }finally{await rm(directory,{recursive:true,force:true});}
}
