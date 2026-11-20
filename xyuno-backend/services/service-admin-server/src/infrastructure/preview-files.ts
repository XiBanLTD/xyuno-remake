import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,openSync,closeSync,writeSync,readSync,fsyncSync,renameSync,unlinkSync,existsSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {NativeFileLock} from './native-file-lock.js';
import {ManagementFailure} from '../business/errors.js';
import type {PreviewFiles} from '../ports/voice-preview.js';
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
export class LocalPreviewFiles implements PreviewFiles {
 constructor(private readonly audioDirectory:string,private readonly taskDirectory:string,private readonly sharedTmp=tmpdir()){mkdirSync(audioDirectory,{recursive:true,mode:0o700});}
 private path(id:string,extension='wav'){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))throw new ManagementFailure('invalid','试听编号无效。');return join(this.audioDirectory,id+'.'+extension);}
 lockSn(sn:string){return NativeFileLock.tryAcquire(join(this.sharedTmp,'lingxin-bridge-sn-'+sha(sn)+'.lock'));}
 lockPreparation(digest:string){return NativeFileLock.tryAcquire(join(this.sharedTmp,'lingxin-voice-prepare-'+digest+'.lock'));}
 allocateTask(appId:string,sn:string){mkdirSync(this.taskDirectory,{recursive:true});const path=join(this.taskDirectory,sha(appId+'\0'+sn)+'.bin'),lock=NativeFileLock.tryAcquire(path+'.lock');if(!lock)throw Error('Task state lock unavailable');let temporary:string|undefined;
  try{let session=0n,turn=0n;if(existsSync(path)){const b=readFileSync(path);if(b.length!==24||b.subarray(0,4).toString()!=='LXS1'||b.readUInt16BE(4)!==1||b.readUInt16BE(6)!==0)throw new ManagementFailure('unavailable','SN 任务计数文件无效，未发起试听。');session=b.readBigUInt64BE(8);turn=b.readBigUInt64BE(16);}session++;turn++;const b=Buffer.alloc(24);b.write('LXS1');b.writeUInt16BE(1,4);b.writeBigUInt64BE(session,8);b.writeBigUInt64BE(turn,16);temporary=path+'.'+randomBytes(8).toString('hex')+'.tmp';const fd=openSync(temporary,'wx',0o600);try{writeSync(fd,b);fsyncSync(fd);}finally{closeSync(fd);}renameSync(temporary,path);return `${sn}^${session}^${turn}`;
  }finally{if(temporary&&existsSync(temporary))unlinkSync(temporary);lock.release();}}
 readAudio(id:string){const path=this.path(id);try{return readFileSync(path);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}}
 writeAudio(id:string,data:Uint8Array){const path=this.path(id);writeFileSync(path,data);chmodSync(path,0o600);}
 deleteAudio(id:string){try{unlinkSync(this.path(id));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
 deleteStream(id:string){try{unlinkSync(this.path(id,'opus'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
 stream(id:string,offset:number){let fd:number|undefined;try{fd=openSync(this.path(id,'opus'),'r');const data=Buffer.alloc(65536),length=readSync(fd,data,0,data.length,offset);return data.subarray(0,length);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return new Uint8Array();throw e;}finally{if(fd!==undefined)closeSync(fd);}}
 openStream(id:string){const path=this.path(id,'opus'),fd=openSync(path,'w',0o600);chmodSync(path,0o600);let closed=false;return {write(data:Uint8Array){writeSync(fd,data);},close(){if(!closed){closed=true;closeSync(fd);}}};}
}
