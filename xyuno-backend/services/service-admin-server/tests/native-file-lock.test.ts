import test from 'node:test';import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';import {once} from 'node:events';
import {mkdtempSync,rmSync,symlinkSync,statSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {NativeFileLock} from '../src/infrastructure/native-file-lock.js';
test('native flock is exclusive across Python/Bun, survives pathname reuse, rejects symlinks and releases on close',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'xyuno-file-lock-')),file=join(directory,'instance.lock');
 const probe=`import fcntl,os,sys\nf=os.open(sys.argv[1],os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)\ntry: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);print('acquired')\nexcept BlockingIOError: print('busy')\n`;
 let held:NativeFileLock|null=null;
 try{
  held=NativeFileLock.tryAcquire(file);assert(held);assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(NativeFileLock.tryAcquire(file),null);
  assert.equal(execFileSync('python3',['-B','-c',probe,file],{encoding:'utf8'}).trim(),'busy');
  held.release();held.release();assert.equal(execFileSync('python3',['-B','-c',probe,file],{encoding:'utf8'}).trim(),'acquired');
  const child=spawn('python3',['-B','-u','-c',`import fcntl,os,sys\nf=os.open(sys.argv[1],os.O_RDWR)\nfcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)\nprint('held',flush=True)\nsys.stdin.read(1)`,file],{stdio:['pipe','pipe','inherit']});
  try{await once(child.stdout!,'data');assert.equal(NativeFileLock.tryAcquire(file),null);}finally{const exit=once(child,'exit');child.stdin!.end('x');await exit;}
  held=NativeFileLock.tryAcquire(file);assert(held);held.release();
  const link=join(directory,'link');symlinkSync(file,link);assert.throws(()=>NativeFileLock.tryAcquire(link));
 }finally{held?.release();rmSync(directory,{recursive:true,force:true});}
});
