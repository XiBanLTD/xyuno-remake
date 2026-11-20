import type {Pool} from 'pg';
import type {ApplicationSkService} from '../business/application-sk.js';
import type {VoicesService} from '../business/voices.js';
import type {SynchronizationResources} from '../business/synchronization/resources.js';
import type {SynchronizationService} from '../business/synchronization/service.js';
import type {OperationsService} from '../business/synchronization/operations.js';
import type {PreviewFiles} from '../ports/voice-preview.js';
import type {BusinessVoicePreview,BindingCloud} from '../ports/business-voices.js';
import {BusinessVoicesService} from '../business/business-voices.js';
import {PgBusinessVoiceRepository} from '../data/business-voices-repository.js';
import {businessRecording} from '../infrastructure/business-recording.js';
import {ManagementFailure} from '../business/errors.js';

export interface BusinessVoicesRuntimeOptions {
 pool:Pool;resources:SynchronizationResources;sync:SynchronizationService;operations:OperationsService;
 previewFiles:PreviewFiles;preview:BusinessVoicePreview;registry:VoicesService;apps:ApplicationSkService;
 config:{lazyVoice:boolean;snapshotVoice:boolean};
}
/** Requires the control-plane instance lock before initialize/recover.
 * previewFiles must be the same LocalPreviewFiles object used by preview. Its
 * default lock path is `${tmpdir()}/lingxin-bridge-sn-${sha256(sn)}.lock`;
 * configure its sharedTmp explicitly when TS service containers share SN locks.
 */
export function createBusinessVoices(options:BusinessVoicesRuntimeOptions){
 const {pool,resources:r,sync,operations,previewFiles,preview,registry,apps,config}=options;
 const repository=new PgBusinessVoiceRepository(pool);
 const cloud:BindingCloud={
  withAdmission:fn=>sync.withAdmission(fn),active:()=>sync.active(),reserveExternal:holder=>sync.reserveExternal(holder),releaseExternal:id=>sync.releaseExternal(id),
  lockSn:async(sn,fn)=>{const lock=previewFiles.lockSn(sn);if(!lock)throw new ManagementFailure('conflict','目标License正在对话，请空闲后重试绑定或解绑。');try{return await fn();}finally{lock.release();}},
  checkSn:sn=>{r.sn(sn);},app:(sn,code)=>r.app(sn,code),listApps:(sn,page,size)=>r.manager.post('/app/management/getBySn',{sn,page_index:page,page_size:size}),
  provisionSns:()=>r.provisionSns(),applicationFields:(app,current)=>sync.applicationFields(app,current),mutate:(body,actor,sn)=>operations.mutate(body,actor,sn),
  operation:id=>r.journal.operation(id),finishOperation:(id,status,result)=>r.journal.finish(id,status,result),
  recordApp:(actor,sn,code)=>r.access.recordApp(actor,sn,code),removeApp:(sn,code)=>r.access.removeApp(sn,code),recordVoiceRoute:(app,voice,sn,code,version)=>r.access.recordVoiceRoute(app,voice,sn,code,version),
  snapshot:(kind,id)=>r.journal.get(kind,id),putSnapshot:(kind,id,data)=>r.journal.put(kind,id,data),forgetApp:(sn,code)=>r.journal.forget(sn,code),clean:value=>r.clean(value),appCode:r.config.appCode,
 };
 const businessVoices=new BusinessVoicesService(repository,{access:apps,registry,preview,cloud,recording:businessRecording,lazyVoice:config.lazyVoice,snapshotVoice:config.snapshotVoice});
 return {businessVoices,repository,async initialize(){await repository.migrate();await repository.recover();},close:()=>businessVoices.close()};
}
