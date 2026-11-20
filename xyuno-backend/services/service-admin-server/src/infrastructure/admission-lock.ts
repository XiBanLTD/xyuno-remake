import {AsyncLocalStorage} from 'node:async_hooks';
import type {AdmissionLock} from '../ports/synchronization.js';
/** Reentrant scope matches the old Console RLock; singleton lifecycle remains required. */
export class ReentrantAdmissionLock implements AdmissionLock {
 private scope=new AsyncLocalStorage<{active:boolean}>();private tail:Promise<void>=Promise.resolve();
 background<T>(action:()=>T):T{return this.scope.exit(action);}
 async run<T>(action:()=>Promise<T>):Promise<T>{if(this.scope.getStore()?.active)return action();const before=this.tail;let release!:()=>void;this.tail=new Promise<void>(r=>release=r);await before;const token={active:true};try{return await this.scope.run(token,action);}finally{token.active=false;release();}}
}
