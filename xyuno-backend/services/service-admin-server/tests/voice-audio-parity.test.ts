import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FfprobeVoiceAudioValidator } from '../src/infrastructure/voice-audio.js';
import { ManagementFailure } from '../src/business/errors.js';
function wav(rate=16000,width=2,seconds=10){const length=rate*width*seconds,b=Buffer.alloc(44+length);b.write('RIFF');b.writeUInt32LE(36+length,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*width,28);b.writeUInt16LE(width,32);b.writeUInt16LE(width*8,34);b.write('data',36);b.writeUInt32LE(length,40);return b;}
test('real ffprobe validates WAV/MP3/M4A and rejection cases identically to original Python',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'xyuno-voice-audio-parity-'));
 try{
  const source=join(directory,'source.wav');writeFileSync(source,wav());
  for(const suffix of ['mp3','m4a'])execFileSync(process.env.XYUNO_TEST_FFMPEG||'ffmpeg',['-v','error','-i',source,join(directory,'converted.'+suffix)]);
  const cases:[string,Uint8Array][]=[['valid.wav',wav()],['upper.WAV',wav()],['short.wav',wav(16000,2,9)],['rate.wav',wav(8000)],['width.wav',wav(16000,4)],['corrupt.wav',Buffer.from('not audio')],['empty.wav',Buffer.alloc(0)],['large.wav',Buffer.alloc(5*1024*1024+1)],['unsupported.ogg',wav()],['converted.mp3',readFileSync(join(directory,'converted.mp3'))],['converted.m4a',readFileSync(join(directory,'converted.m4a'))]];
  const validator=new FfprobeVoiceAudioValidator(process.env.XYUNO_TEST_FFPROBE||'ffprobe');
  for(const [filename,bytes] of cases){const file=join(directory,'input');writeFileSync(file,bytes);const expected=JSON.parse(execFileSync(process.env.XYUNO_TEST_PYTHON||'python3',['-B','-c',`import json,sys;sys.path.insert(0,sys.argv[1]+'/apps');from webui.oss_audio import validate_audio;from webui.access import AccessError\ntry: print(json.dumps({'status':200,'suffix':validate_audio(open(sys.argv[2],'rb').read(),sys.argv[3])}))\nexcept AccessError as e: print(json.dumps({'status':e.status,'message':e.message}))`,process.env.XYUNO_LEGACY_ROOT||'/Users/markqin/xb-project/xyuno',file,filename],{encoding:'utf8'}));let actual;try{actual={status:200,suffix:await validator.validate(bytes,filename)};}catch(error){assert(error instanceof ManagementFailure);actual={status:error.kind==='unavailable'?503:400,message:error.message};}assert.deepEqual(actual,expected,filename);}
 }finally{rmSync(directory,{recursive:true,force:true});}
});
