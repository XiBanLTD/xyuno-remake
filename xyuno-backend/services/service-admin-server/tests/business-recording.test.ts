import test from 'node:test';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {mkdtempSync,writeFileSync,readFileSync,rmSync,copyFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import {fileURLToPath} from 'node:url';
import {businessRecording} from '../src/infrastructure/business-recording.js';
test('actual Linux ffmpeg converts WebM/Opus to bounded PCM and native Linux Bun flock excludes a second owner', {timeout:30000},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'xyuno-recording-native-'));
 const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']});
 try{
  const data=Buffer.alloc(44+24000*2);data.write('RIFF',0);data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);data.writeUInt32LE(24000,24);data.writeUInt32LE(48000,28);data.writeUInt16LE(2,32);data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(data.length-44,40);
  const input=join(directory,'source.wav'),webm=join(directory,'recording.webm');writeFileSync(input,data);
  docker('run','--rm','--network','none','-v',`${directory}:${directory}`,'xyuno-voice-media:acceptance','ffmpeg','-v','error','-i',input,'-c:a','libopus',webm);
  const converted=await businessRecording(readFileSync(webm),'audio/webm;codecs=opus',async(folder,args)=>{docker('run','--rm','--network','none','-v',`${folder}:${folder}`,'xyuno-voice-media:acceptance','ffmpeg',...args);});
  assert.equal(converted.suffix,'.wav');assert.equal(Buffer.from(converted.data).toString('ascii',0,4),'RIFF');assert(converted.data.length>40000&&converted.data.length<60000);
  await assert.rejects(businessRecording(data,'audio/unsupported'),{kind:'unsupported_media'});
  await assert.rejects(businessRecording(Buffer.from('bad'),'audio/webm',async()=>{throw Error('controlled converter failure');}),{kind:'unprocessable'});
  const module=join(directory,'lock.ts');copyFileSync(fileURLToPath(new URL('../src/infrastructure/native-file-lock.ts',import.meta.url)),module);
  const result=docker('run','--rm','--network','none','-v',`${directory}:/test`,'oven/bun:1.4.4','bun','-e',`import {NativeFileLock} from '/test/lock.ts';const a=NativeFileLock.tryAcquire('/tmp/xyuno-native-instance.lock');if(!a)throw Error('acquire');const child=Bun.spawnSync(['bun','-e',"import {NativeFileLock} from '/test/lock.ts';if(NativeFileLock.tryAcquire('/tmp/xyuno-native-instance.lock'))process.exit(1)"]);if(child.exitCode!==0)throw Error('not exclusive: '+child.exitCode+' '+child.stderr.toString());a.release();const b=NativeFileLock.tryAcquire('/tmp/xyuno-native-instance.lock');if(!b)throw Error('release');b.release();console.log(process.platform,process.arch,'flock verified');`);
  assert.match(result,/linux (arm64|x64) flock verified/);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('Linux named volume shares native flock across separate Bun and Python containers', {timeout:30000},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'xyuno-lock-volume-')),name=`xyuno-lock-acceptance-${process.pid}-${Date.now()}`,containers:string[]=[];
 const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}).trim();
 const py=`import os,fcntl\nf=os.open('/locks/shared.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)\ntry: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);print('acquired',flush=True)\nexcept BlockingIOError: print('busy',flush=True)`;
 const bun=`import {NativeFileLock} from '/test/lock.ts';const lock=NativeFileLock.tryAcquire('/locks/shared.lock');console.log(lock?'acquired':'busy');`;
 const ready=async(id:string)=>{for(let i=0;i<50;i++){if(docker('logs',id).includes('acquired'))return;await new Promise(r=>setTimeout(r,100));}throw Error('lock owner not ready');};
 try{
  copyFileSync(fileURLToPath(new URL('../src/infrastructure/native-file-lock.ts',import.meta.url)),join(directory,'lock.ts'));docker('volume','create',name);
  const common=['--network','none','-v',`${name}:/locks`],bunArgs=['-v',`${directory}:/test:ro`,'oven/bun:1.4.4','bun','-e'];
  const owner=docker('run','-d','--name',name+'-bun',...common,...bunArgs,bun+`if(!lock)process.exit(1);setInterval(()=>{},1000);`);containers.push(owner);await ready(owner);
  assert.equal(docker('run','--rm',...common,'xyuno-voice-media:acceptance','python3','-u','-c',py),'busy');
  docker('rm','-f',owner);containers.splice(containers.indexOf(owner),1);
  const python=docker('run','-d','--name',name+'-python',...common,'xyuno-voice-media:acceptance','python3','-u','-c',py+'\nimport time;time.sleep(30)');containers.push(python);await ready(python);
  assert.equal(docker('run','--rm',...common,...bunArgs,bun),'busy');
  docker('rm','-f',python);containers.splice(containers.indexOf(python),1);
  assert.equal(docker('run','--rm',...common,...bunArgs,bun),'acquired');
 }finally{for(const id of containers)docker('rm','-f',id);docker('volume','rm',name);rmSync(directory,{recursive:true,force:true});}
});
