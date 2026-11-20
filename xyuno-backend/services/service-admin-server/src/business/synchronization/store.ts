import type {Principal} from '../../ports/bootstrap.js';
import type {SyncStore,SyncStoreRepository,DraftRows,ObjectValue} from '../../ports/synchronization.js';
import {fail,pythonJson} from './values.js';
export class BusinessSyncStore implements SyncStore {
 constructor(private readonly repository:SyncStoreRepository){}
 private async voice(rows:DraftRows,fields:ObjectValue){if(fields.timbre_code){const voice=await rows.voice(fields.timbre_code);if(voice&&voice.state!=='completed')fail('conflict','音色正在删除、已删除或结果待核实，不能绑定。');}}
 withVoiceGuard<T>(fields:ObjectValue,action:()=>Promise<T>){return this.repository.transaction(async rows=>{await this.voice(rows,fields);return action();});}
 async saveDraft(sn:string,code:string,fields:ObjectValue,actor:string,revision:number|bigint){await this.repository.transaction(async rows=>{await this.voice(rows,fields);const current=await rows.draft(sn,code);if(BigInt(current?.revision??0)!==BigInt(revision))fail('conflict','草稿已被其他页面更新，请重新打开应用后再保存。');if(current&&['syncing','uncertain'].includes(current.state))fail('conflict','此配置正在同步或结果待核实，请先核实云端状态。');await rows.writeDraft(sn,code,pythonJson(fields,false),actor,BigInt(revision)+1n);await rows.audit(actor,code,sn);});return this.repository.draft(sn,code);}
 async claim(sn:string,code:string,revision:number|bigint){if(!await this.repository.claimChanged(sn,code,revision))fail('conflict','草稿版本已改变、正在同步或结果待核实。');}
 draft(sn:string,code:string){return this.repository.draft(sn,code);}
 finishDraft(sn:string,code:string,revision:number|bigint,state:string,message:string){return this.repository.finishDraft(sn,code,revision,state,message);}
 deleteDraft(sn:string,code:string){return this.repository.deleteDraft(sn,code);}
 createJob(id:string,actor:string,target:string){return this.repository.createJob(id,actor,target);}
 async job(actor:Principal,id?:string){const value=await this.repository.job(actor,id);if(id&&!value)fail('not_found','同步任务不存在。');return value;}
 uncertain(target:string){return this.repository.uncertain(target);}
 finishJob(id:string,state:string,message:string){return this.repository.finishJob(id,state,message);}
 progress(id:string,message:string){return this.repository.progress(id,message);}
 recover(){return this.repository.recover();}
}
