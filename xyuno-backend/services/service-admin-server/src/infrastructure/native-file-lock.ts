import {openSync,closeSync,constants} from 'node:fs';
import {createRequire} from 'node:module';
type Ffi = {dlopen(path:string,symbols:Record<string,{args:unknown[];returns:unknown}>):{symbols:Record<string,(...args:number[])=>number>};FFIType:{i32:unknown;ptr:unknown};read:{i32(pointer:number):number}};
let native:{flock:(fd:number,flags:number)=>number;errno:()=>number}|undefined;
function libc(){
 if(native)return native;
 const ffi=createRequire(import.meta.url)('bun:ffi') as Ffi;
 const symbol=process.platform==='darwin'?'__error':'__errno_location';
 const library=ffi.dlopen(process.platform==='darwin'?'/usr/lib/libSystem.B.dylib':'libc.so.6',{
  flock:{args:[ffi.FFIType.i32,ffi.FFIType.i32],returns:ffi.FFIType.i32},[symbol]:{args:[],returns:ffi.FFIType.ptr},
 });
 native={flock:library.symbols.flock!,errno:()=>ffi.read.i32(library.symbols[symbol]!())};return native;
}
/** Native advisory lock interoperable with Python fcntl and gateway flock.
 * Owner retains the descriptor until release; files are never unlinked/replaced.
 */
export class NativeFileLock {
 private constructor(private descriptor:number|undefined){}
 static tryAcquire(path:string):NativeFileLock|null{
  const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
  try{
   const api=libc();if(api.flock(fd,2|4)===0)return new NativeFileLock(fd);
   const errno=api.errno();if(errno===11||errno===35){closeSync(fd);return null;}
   throw Error('flock failed with errno '+errno);
  }catch(error){closeSync(fd);throw error;}
 }
 release(){if(this.descriptor===undefined)return;const fd=this.descriptor;this.descriptor=undefined;closeSync(fd);}
}
