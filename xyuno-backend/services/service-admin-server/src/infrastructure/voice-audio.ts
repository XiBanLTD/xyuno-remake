import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { VoiceAudioValidator } from '../ports/voices.js';
import { ManagementFailure } from '../business/errors.js';
export const MAX_AUDIO_BYTES=5*1024*1024;
export class FfprobeVoiceAudioValidator implements VoiceAudioValidator {
 constructor(private readonly executable='ffprobe'){}
 async validate(data:Uint8Array,filename:unknown){
  if(typeof filename!=='string')throw new TypeError('filename must be a string');
  const suffix=extname(filename).toLowerCase();if(!['.wav','.mp3','.m4a'].includes(suffix)||data.length===0||data.length>MAX_AUDIO_BYTES)throw new ManagementFailure('invalid','请上传 5MiB 以内的 WAV、MP3 或 M4A 音频。');
  const folder=await mkdtemp(join(tmpdir(),'lingxin-voice-'));let info:any;
  try{const file=join(folder,'audio'+suffix);await writeFile(file,data,{mode:0o600});try{const result=await promisify(execFile)(this.executable,['-v','error','-protocol_whitelist','file','-format_whitelist','wav,mp3,mov','-show_entries','format=format_name,duration:stream=codec_type,codec_name,sample_rate','-of','json',file],{timeout:15000,maxBuffer:4*1024*1024});info=JSON.parse(result.stdout);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw new ManagementFailure('unavailable','服务器尚未安装 ffprobe，暂不能校验上传音频。');throw new ManagementFailure('invalid','无法读取音频，请检查文件是否完整。');}}finally{await rm(folder,{recursive:true,force:true});}
  const streams=info.streams??[],audio=streams.filter((s:any)=>s.codec_type==='audio'),formats=new Set((info.format?.format_name??'').split(',')),expected={'.wav':'wav','.mp3':'mp3','.m4a':'m4a'}[suffix];const duration=Number(info.format?.duration??0);
  if(!formats.has(expected)||audio.length!==1||streams.some((s:any)=>s.codec_type==='video')||Number(audio[0]?.sample_rate??0)<16000||duration<=0||(suffix==='.wav'&&audio[0]?.codec_name!=='pcm_s16le'))throw new ManagementFailure('invalid','音频格式不符合要求：采样率至少 16kHz，WAV 须为 16bit PCM，不能包含视频。');
  if(!Number.isFinite(duration)||duration<10)throw new ManagementFailure('invalid','录音不足 10 秒，请录制 10～20 秒，并包含超过 5 秒的连续讲话；补静音不能替代有效语音。');return suffix;
 }
}
